"""Train the burn-severity model and store zones, predictions and model runs in PostGIS.

Inputs (everything except the Sentinel-2 core bands is optional and skipped when absent):

  Sentinel-2   --pre-dir / --post-dir: B04, B08, B12 (+ B05 B06 B07 B8A B11 and SCL).
               Put the bands directly in the directory (one scene) or in one
               sub-directory per scene (a cloud-masked median composite is built).
  Sentinel-1   --s1-pre-dir / --s1-post-dir: VV.tif and VH.tif (same scene rules).
  Terrain      --dem: DEM GeoTIFF (elevation + slope).
  PostGIS      field_plots, peat_areas, burned_area_ref and hotspots tables.

Open data: fetch_open_data.py downloads Sentinel-2, Copernicus DEM, FIRMS hotspots (and
optionally Sentinel-1). The GEE script exports the same bands as pre_B04.tif/post_B04.tif,
s1_pre_VV.tif/s1_post_VV.tif, dem.tif, climate.tif and manifest.json. Pass its download
folder with --gee-dir; the manifest supplies fire dates unless --fire-start/--fire-end
are given explicitly.

End-to-end GEE flow:
    1. Run ml_pipeline/reforest_gee_get_data.js in the Earth Engine Code Editor and start
       the export tasks.
    2. Download all files from the configured Drive folder into one local directory.
    3. DATABASE_URL=... python ml_pipeline/train_rf.py --gee-dir data/reforest_ai_data

Labels: when the field_plots table has enough usable plots the model is trained and
validated on them (spatial block cross-validation). Otherwise it falls back to
dNBR-threshold proxy labels, and the reported accuracy is only agreement with dNBR.

Usage:
    DATABASE_URL=postgresql://user:pass@db:5432/dbname python ml_pipeline/train_rf.py --pre-dir data/pre --post-dir data/post
"""

import argparse
import csv
import hashlib
import json
import math
import os
import re
import time
import warnings
from pathlib import Path
from typing import NamedTuple, Optional

import numpy as np
from affine import Affine

# Optional imports with graceful fallbacks
try:
    import rasterio
    from rasterio.features import geometry_mask, rasterize, shapes
    from rasterio.transform import array_bounds, rowcol
    from rasterio.warp import Resampling, reproject, transform_bounds, transform_geom
    HAS_RASTERIO = True
except ImportError:
    HAS_RASTERIO = False

try:
    from sklearn.ensemble import RandomForestClassifier
    from sklearn.metrics import accuracy_score, confusion_matrix, f1_score
    from sklearn.model_selection import GroupKFold
    HAS_SKLEARN = True
except ImportError:
    HAS_SKLEARN = False

import psycopg2
from psycopg2 import sql
from psycopg2.extras import Json, execute_values

SEVERITY_LABELS = [
    "Tidak Terbakar",
    "Keparahan Rendah",
    "Keparahan Sedang-Rendah",
    "Keparahan Sedang-Tinggi",
    "Keparahan Tinggi",
]

S2_REQUIRED = ("B04", "B08", "B12")
S2_OPTIONAL = ("B05", "B06", "B07", "B8A", "B11")
BAND_ALIASES = {
    "B04": ("B04", "B4"),
    "B05": ("B05", "B5"),
    "B06": ("B06", "B6"),
    "B07": ("B07", "B7"),
    "B08": ("B08", "B8"),
}
# SCL classes: 0 no data, 1 saturated, 3 cloud shadow, 6 water, 8/9 cloud, 10 cirrus, 11 snow
DEFAULT_SCL_MASK = (0, 1, 3, 6, 8, 9, 10, 11)

SCHEMA_SQL = """
CREATE EXTENSION IF NOT EXISTS postgis;

ALTER TABLE zones ADD COLUMN IF NOT EXISTS elevation_m DOUBLE PRECISION;
ALTER TABLE zones ADD COLUMN IF NOT EXISTS slope_deg DOUBLE PRECISION;
ALTER TABLE zones ADD COLUMN IF NOT EXISTS rain_post_mm DOUBLE PRECISION;
ALTER TABLE zones ADD COLUMN IF NOT EXISTS prediction_source TEXT;
ALTER TABLE zones ADD COLUMN IF NOT EXISTS model_run_id BIGINT;
ALTER TABLE zones ADD COLUMN IF NOT EXISTS pixel_count INTEGER;
ALTER TABLE zones ADD COLUMN IF NOT EXISTS class_share JSONB;

CREATE TABLE IF NOT EXISTS model_runs (
    id          SERIAL PRIMARY KEY,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    status      TEXT NOT NULL,
    metadata    JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS burn_zones (
    id          TEXT PRIMARY KEY,
    geom        geometry(Geometry, 4326) NOT NULL,
    properties  JSONB NOT NULL DEFAULT '{}'::jsonb,
    area_ha     DOUBLE PRECISION,
    dnbr_mean   DOUBLE PRECISION,
    ndvi_pre_mean DOUBLE PRECISION,
    ndvi_post_mean DOUBLE PRECISION,
    severity_class INTEGER,
    severity_label TEXT,
    model_confidence DOUBLE PRECISION,
    pixel_count INTEGER,
    last_run_id INTEGER REFERENCES model_runs(id),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE burn_zones ADD COLUMN IF NOT EXISTS area_ha DOUBLE PRECISION;
ALTER TABLE burn_zones ADD COLUMN IF NOT EXISTS dnbr_mean DOUBLE PRECISION;
ALTER TABLE burn_zones ADD COLUMN IF NOT EXISTS ndvi_pre_mean DOUBLE PRECISION;
ALTER TABLE burn_zones ADD COLUMN IF NOT EXISTS ndvi_post_mean DOUBLE PRECISION;
ALTER TABLE burn_zones ADD COLUMN IF NOT EXISTS severity_class INTEGER;
ALTER TABLE burn_zones ADD COLUMN IF NOT EXISTS severity_label TEXT;
ALTER TABLE burn_zones ADD COLUMN IF NOT EXISTS model_confidence DOUBLE PRECISION;
ALTER TABLE burn_zones ADD COLUMN IF NOT EXISTS pixel_count INTEGER;
ALTER TABLE burn_zones ADD COLUMN IF NOT EXISTS last_run_id INTEGER REFERENCES model_runs(id);
CREATE INDEX IF NOT EXISTS burn_zones_geom_idx ON burn_zones USING GIST (geom);

CREATE TABLE IF NOT EXISTS zone_predictions (
    id                  SERIAL PRIMARY KEY,
    run_id              INTEGER NOT NULL REFERENCES model_runs(id) ON DELETE CASCADE,
    zone_id             TEXT NOT NULL REFERENCES burn_zones(id) ON DELETE CASCADE,
    predicted_class     INTEGER,
    severity_label      TEXT,
    confidence          DOUBLE PRECISION,
    class_probabilities JSONB,
    feature_means       JSONB,
    pixel_count         INTEGER,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE zone_predictions ADD COLUMN IF NOT EXISTS run_id INTEGER REFERENCES model_runs(id);
ALTER TABLE zone_predictions ADD COLUMN IF NOT EXISTS predicted_class INTEGER;
ALTER TABLE zone_predictions ADD COLUMN IF NOT EXISTS severity_label TEXT;
ALTER TABLE zone_predictions ADD COLUMN IF NOT EXISTS class_probabilities JSONB;
ALTER TABLE zone_predictions ADD COLUMN IF NOT EXISTS feature_means JSONB;
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'zone_predictions'::regclass
          AND confrelid = 'burn_zones'::regclass
          AND contype = 'f'
    ) THEN
        ALTER TABLE zone_predictions
            ADD CONSTRAINT zone_predictions_burn_zone_fk
            FOREIGN KEY (zone_id) REFERENCES burn_zones(id) NOT VALID;
    END IF;
END;
$$;
CREATE INDEX IF NOT EXISTS zone_predictions_run_idx ON zone_predictions (run_id);
CREATE INDEX IF NOT EXISTS idx_zone_predictions_zone ON zone_predictions (zone_id);

CREATE TABLE IF NOT EXISTS feature_importances (
    id           SERIAL PRIMARY KEY,
    run_id       INTEGER NOT NULL REFERENCES model_runs(id) ON DELETE CASCADE,
    feature_name TEXT NOT NULL,
    feature_group TEXT NOT NULL,
    importance   DOUBLE PRECISION NOT NULL,
    rank         INTEGER NOT NULL,
    UNIQUE (run_id, feature_name)
);

CREATE TABLE IF NOT EXISTS severity_contours (
    id             BIGSERIAL PRIMARY KEY,
    run_id         INTEGER NOT NULL REFERENCES model_runs(id) ON DELETE CASCADE,
    severity_class INTEGER NOT NULL CHECK (severity_class BETWEEN 1 AND 4),
    severity_label TEXT NOT NULL,
    area_ha        DOUBLE PRECISION NOT NULL,
    geom           geometry(Geometry, 4326) NOT NULL
);
CREATE INDEX IF NOT EXISTS severity_contours_geom_idx ON severity_contours USING GIST (geom);
CREATE INDEX IF NOT EXISTS severity_contours_run_idx ON severity_contours (run_id);

CREATE TABLE IF NOT EXISTS burned_area_ref (
    id         TEXT PRIMARY KEY,
    geom       geometry(Geometry, 4326) NOT NULL,
    properties JSONB NOT NULL DEFAULT '{}'::jsonb,
    source     TEXT NOT NULL DEFAULT 'GEE_MCD64A1',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS burned_area_ref_geom_idx ON burned_area_ref USING GIST (geom);

CREATE TABLE IF NOT EXISTS hotspots (
    id          BIGSERIAL PRIMARY KEY,
    geom        geometry(Point, 4326) NOT NULL,
    latitude    DOUBLE PRECISION NOT NULL,
    longitude   DOUBLE PRECISION NOT NULL,
    acq_date    DATE NOT NULL,
    acq_time    TEXT NOT NULL DEFAULT '',
    satellite   TEXT,
    instrument  TEXT,
    confidence  TEXT,
    frp         DOUBLE PRECISION,
    daynight    TEXT,
    source      TEXT NOT NULL,
    UNIQUE (source, acq_date, acq_time, latitude, longitude)
);
CREATE INDEX IF NOT EXISTS hotspots_geom_idx ON hotspots USING GIST (geom);
CREATE INDEX IF NOT EXISTS hotspots_date_idx ON hotspots (acq_date);
"""


class Grid(NamedTuple):
    shape: tuple
    transform: object
    crs: object


class FieldSamples(NamedTuple):
    x: np.ndarray
    y: np.ndarray
    groups: np.ndarray
    plots: int


# --------------------------------------------------------------------------- #
# Small helpers
# --------------------------------------------------------------------------- #
def note(issues, message):
    print(f"Notice: {message}")
    issues.append(message)


def soft_call(cur, issues, label, func):
    """Run an optional step; on failure record a note and carry on without it."""
    if cur is not None:
        cur.execute("SAVEPOINT soft_call")
    try:
        result = func()
    except Exception as error:  # noqa: BLE001 - optional layers must never stop the run
        if cur is not None:
            cur.execute("ROLLBACK TO SAVEPOINT soft_call")
        note(issues, f"{label} skipped: {error}")
        return None
    if cur is not None:
        cur.execute("RELEASE SAVEPOINT soft_call")
    return result


def ident(name):
    """Safely quote a (possibly schema-qualified) table name."""
    return sql.SQL(".").join(sql.Identifier(part) for part in name.split("."))


def table_exists(cur, table):
    cur.execute("SELECT to_regclass(%s) IS NOT NULL", (table,))
    return cur.fetchone()[0]


def ratio(numerator, denominator):
    result = np.full(numerator.shape, np.nan, dtype="float32")
    np.divide(
        numerator,
        denominator,
        out=result,
        where=np.isfinite(denominator) & (np.abs(denominator) > 1e-6),
    )
    return result


def norm_diff(a, b):
    return ratio(a - b, a + b)


def median_stack(arrays):
    if len(arrays) == 1:
        return arrays[0]
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        return np.nanmedian(np.stack(arrays), axis=0).astype("float32")


def dnbr_to_class(dnbr):
    if dnbr < 0.10:
        return 0
    if dnbr < 0.27:
        return 1
    if dnbr < 0.44:
        return 2
    if dnbr < 0.66:
        return 3
    return 4


def dnbr_labels(dnbr):
    return np.select(
        [dnbr < 0.10, dnbr < 0.27, dnbr < 0.44, dnbr < 0.66],
        [0, 1, 2, 3],
        default=4,
    )


# --------------------------------------------------------------------------- #
# Raster loading (Sentinel-2, Sentinel-1, terrain, climate)
# --------------------------------------------------------------------------- #
def band_candidates(band: str):
    return BAND_ALIASES.get(band, (band,))


def find_band_file(scene: Path, band: str, prefix: Optional[str] = None):
    """Find a band GeoTIFF supporting exact (B04.tif), unpadded (B4.tif), and prefixed (pre_B4.tif / prefix_B4.tif) names."""
    candidates = band_candidates(band)
    if prefix:
        for cand in candidates:
            pfx = scene / f"{prefix}_{cand}.tif"
            if pfx.exists():
                return pfx
    for cand in candidates:
        exact = scene / f"{cand}.tif"
        if exact.exists():
            return exact
    if scene.name:
        for cand in candidates:
            prefixed = scene / f"{scene.name}_{cand}.tif"
            if prefixed.exists():
                return prefixed
    for cand in candidates:
        matches = sorted(scene.glob(f"*_{cand}.tif"))
        if matches:
            return matches[0]
    return None


def dnbr_to_priority(dnbr):
    if dnbr >= 0.44:
        return "PRIORITY_1"
    if dnbr >= 0.27:
        return "PRIORITY_2"
    return "PRIORITY_3"


def severity_to_priority(severity_label):
    if severity_label in ("Keparahan Tinggi", "Keparahan Sedang-Tinggi"):
        return "PRIORITY_1"
    if severity_label == "Keparahan Sedang-Rendah":
        return "PRIORITY_2"
    return "PRIORITY_3"


def find_scenes(directory: Path, marker: str = "B04.tif", prefix: Optional[str] = None):
    """A directory is one scene if it holds the marker band, else each sub-directory is."""
    marker_band = Path(marker).stem
    if find_band_file(directory, marker_band, prefix) is not None:
        return [directory]
    scenes = sorted(
        p for p in directory.iterdir()
        if p.is_dir() and find_band_file(p, marker_band, prefix) is not None
    )
    if not scenes:
        raise FileNotFoundError(f"No scene with {marker} found in {directory}")
    return scenes


def reference_grid(directory: Path, prefix: Optional[str] = None) -> Grid:
    scene = find_scenes(directory, prefix=prefix)[0]
    b08_path = find_band_file(scene, "B08", prefix)
    if b08_path is None:
        raise FileNotFoundError(f"No B08/B8 raster found in {scene}")
    with rasterio.open(b08_path) as source:
        if source.crs is None:
            raise ValueError("Raster CRS is missing")
        return Grid(source.shape, source.transform, source.crs)


def read_to_grid(path: Path, grid: Grid, resampling, band: int = 1):
    """Read a raster band and resample it onto the reference grid when it differs."""
    if not path.exists():
        raise FileNotFoundError(f"Missing raster: {path}")
    with rasterio.open(path) as source:
        values = source.read(band, masked=True).astype("float32").filled(np.nan)
        same_grid = (
            source.shape == grid.shape
            and source.crs == grid.crs
            and source.transform.almost_equals(grid.transform)
        )
        if same_grid:
            return values
        out = np.full(grid.shape, np.nan, dtype="float32")
        reproject(
            source=values,
            destination=out,
            src_transform=source.transform,
            src_crs=source.crs,
            dst_transform=grid.transform,
            dst_crs=grid.crs,
            resampling=resampling,
            src_nodata=np.nan,
            dst_nodata=np.nan,
        )
        return out


def to_reflectance(values, scale, offset):
    """DN -> reflectance. Leaves data alone when it already looks like 0-1 reflectance."""
    finite = values[np.isfinite(values)]
    if finite.size == 0:
        return values
    sample = finite[:: max(1, finite.size // 100_000)]
    if np.percentile(sample, 99) <= 2.0:
        return np.clip(values, 0, None).astype("float32")
    return np.clip((values + offset) / scale, 0, None).astype("float32")


def load_s2_composite(directory: Path, grid: Grid, args, issues, prefix: Optional[str] = None):
    scenes = find_scenes(directory, prefix=prefix)
    per_band = {band: [] for band in S2_REQUIRED + S2_OPTIONAL}
    for scene in scenes:
        mask = None
        scl_path = find_band_file(scene, "SCL", prefix)
        if scl_path is not None:
            scl = read_to_grid(scl_path, grid, Resampling.nearest)
            scl_valid = np.isfinite(scl)
            scl_classes = np.zeros(scl.shape, dtype="int16")
            scl_classes[scl_valid] = np.rint(scl[scl_valid]).astype("int16")
            mask = ~scl_valid | np.isin(scl_classes, args.scl_mask)
        elif prefix is None:
            note(issues, f"{scene} has no SCL.tif: clouds are not masked for this scene")
        for band in per_band:
            path = find_band_file(scene, band, prefix)
            if path is None:
                continue
            values = read_to_grid(path, grid, Resampling.bilinear)
            values = to_reflectance(values, args.reflectance_scale, args.reflectance_offset)
            if mask is not None:
                values = np.where(mask, np.nan, values).astype("float32")
            per_band[band].append(values)

    composite = {
        band: median_stack(arrays)
        for band, arrays in per_band.items()
        if len(arrays) == len(scenes)
    }
    missing = [band for band in S2_REQUIRED if band not in composite]
    if missing:
        raise FileNotFoundError(f"{directory} is missing required bands: {', '.join(missing)}")
    return composite, len(scenes)


def to_db(values):
    """Sentinel-1 backscatter -> dB. Linear data (no negative values) is converted."""
    finite = values[np.isfinite(values)]
    if finite.size and np.percentile(finite[:: max(1, finite.size // 100_000)], 1) > 0:
        linear = np.where(values > 0, values, np.nan)
        with np.errstate(invalid="ignore", divide="ignore"):
            return (10.0 * np.log10(linear)).astype("float32"), True
    return values, False


def load_s1_composite(directory: Path, grid: Grid, issues):
    scenes = find_scenes(directory, "VV.tif")
    composite = {}
    converted = False
    for polarisation in ("VV", "VH"):
        arrays = []
        for scene in scenes:
            pol_path = find_band_file(scene, polarisation)
            if pol_path is None:
                raise FileNotFoundError(f"Missing raster for {polarisation} in {scene}")
            values, was_linear = to_db(
                read_to_grid(pol_path, grid, Resampling.bilinear)
            )
            converted = converted or was_linear
            arrays.append(values)
        composite[polarisation] = median_stack(arrays)
    if converted:
        note(issues, "Sentinel-1 looked like linear backscatter and was converted to dB")
    return composite


def load_s1_flat(directory: Path, prefix: str, grid: Grid, issues):
    """Load GEE's single pre/post Sentinel-1 composite from a flat download folder."""
    composite = {}
    converted = False
    for polarisation in ("VV", "VH"):
        path = find_band_file(directory, polarisation, prefix)
        if path is None:
            raise FileNotFoundError(f"Missing {prefix}_{polarisation}.tif in {directory}")
        values, was_linear = to_db(read_to_grid(path, grid, Resampling.bilinear))
        converted = converted or was_linear
        composite[polarisation] = values
    if converted:
        note(issues, f"{prefix} Sentinel-1 looked like linear backscatter and was converted to dB")
    return composite


def grid_pixel_size_meters(grid: Grid):
    dx = abs(grid.transform.a)
    dy = abs(grid.transform.e)
    if grid.crs is not None and grid.crs.is_geographic:
        _, south, _, north = array_bounds(grid.shape[0], grid.shape[1], grid.transform)
        lat0 = 0.5 * (south + north)
        meters_per_deg_lat = 111_320.0
        meters_per_deg_lon = max(1e-6, 111_320.0 * math.cos(math.radians(lat0)))
        return dx * meters_per_deg_lon, dy * meters_per_deg_lat
    return dx, dy


def pixel_area_ha_by_row(grid: Grid):
    """Return each raster row's geodesic pixel area, preserving latitude variation."""
    transform = grid.transform
    if not grid.crs.is_geographic:
        area = abs(transform.a * transform.e - transform.b * transform.d) / 10_000.0
        return np.full(grid.shape[0], area, dtype="float64")

    try:
        from pyproj import Geod

        geod = Geod(ellps="WGS84")
        areas = np.empty(grid.shape[0], dtype="float64")
        for row in range(grid.shape[0]):
            corners = [
                transform * (0, row),
                transform * (1, row),
                transform * (1, row + 1),
                transform * (0, row + 1),
            ]
            area, _ = geod.polygon_area_perimeter(
                [point[0] for point in corners], [point[1] for point in corners]
            )
            areas[row] = abs(area) / 10_000.0
        return areas
    except ImportError:
        radius_m = 6_371_008.8
        areas = np.empty(grid.shape[0], dtype="float64")
        for row in range(grid.shape[0]):
            top = math.radians((transform * (0, row))[1])
            bottom = math.radians((transform * (0, row + 1))[1])
            areas[row] = (
                radius_m**2
                * math.radians(abs(transform.a))
                * abs(math.sin(top) - math.sin(bottom))
                / 10_000.0
            )
        return areas


def block_step_in_grid_units(grid: Grid, block_m: float):
    if grid.crs is not None and grid.crs.is_geographic:
        _, south, _, north = array_bounds(grid.shape[0], grid.shape[1], grid.transform)
        lat0 = 0.5 * (south + north)
        meters_per_deg_lat = 111_320.0
        meters_per_deg_lon = max(1e-6, 111_320.0 * math.cos(math.radians(lat0)))
        return block_m / meters_per_deg_lon, block_m / meters_per_deg_lat
    return block_m, block_m


def load_terrain(path: Path, grid: Grid):
    with rasterio.open(path) as source:
        descriptions = [str(d or "").lower() for d in (source.descriptions or ())]
        elev_band = next((i + 1 for i, d in enumerate(descriptions) if "elev" in d), 1)
        slope_band = next((i + 1 for i, d in enumerate(descriptions) if "slope" in d), None)
        if slope_band is None and source.count >= 2:
            slope_band = 2 if elev_band != 2 else 1

    elevation = read_to_grid(path, grid, Resampling.bilinear, band=elev_band)
    if slope_band is not None:
        slope = read_to_grid(path, grid, Resampling.bilinear, band=slope_band)
    else:
        dx_m, dy_m = grid_pixel_size_meters(grid)
        dy, dx = np.gradient(elevation, dy_m, dx_m)
        slope = np.degrees(np.arctan(np.hypot(dx, dy))).astype("float32")
    return elevation, slope


def load_climate(path: Path, grid: Grid, issues=None):
    with rasterio.open(path) as source:
        count = source.count
        descriptions = list(source.descriptions or ())
        small_grid = source.width <= 4 or source.height <= 4

    layers = {}
    for idx in range(1, count + 1):
        desc = descriptions[idx - 1] if idx - 1 < len(descriptions) else None
        if desc and desc.strip():
            name = desc.strip()
        elif path.stem == "rain_post" and count == 1:
            name = "rain_post_mm"
        else:
            name = f"climate_band_{idx}"

        resampling = Resampling.nearest if small_grid else Resampling.bilinear
        values = read_to_grid(path, grid, resampling, band=idx)
        if not np.isfinite(values).any() and resampling != Resampling.nearest:
            values = read_to_grid(path, grid, Resampling.nearest, band=idx)
        if not np.isfinite(values).any():
            if issues is not None:
                note(issues, f"Climate band '{name}' in {path.name} has no valid pixels: skipped")
            continue
        if np.isnan(values).any():
            fill_val = float(np.nanmedian(values))
            values = np.where(np.isfinite(values), values, fill_val).astype("float32")
        layers[name] = values
    return layers


# --------------------------------------------------------------------------- #
# PostGIS layers -> rasters aligned with the Sentinel-2 grid
# --------------------------------------------------------------------------- #
def grid_bounds_wgs84(grid: Grid, pad: float = 0.0):
    west, south, east, north = array_bounds(grid.shape[0], grid.shape[1], grid.transform)
    w, s, e, n = transform_bounds(grid.crs, "EPSG:4326", west, south, east, north)
    return w - pad, s - pad, e + pad, n + pad


def rasterize_shapes(shapes, grid: Grid):
    if not shapes:
        return np.zeros(grid.shape, dtype="float32")
    return rasterize(
        shapes, out_shape=grid.shape, transform=grid.transform, fill=0.0, dtype="float32"
    )


def peat_layer(cur, table, depth_column, grid: Grid):
    """Peat depth when depth_column is given, otherwise 1.0 inside peat polygons (presence)."""
    epsg = grid.crs.to_epsg()
    west, south, east, north = grid_bounds_wgs84(grid)
    value = sql.Identifier(depth_column) if depth_column else sql.SQL("1.0")
    cur.execute(
        sql.SQL(
            "SELECT ST_AsGeoJSON(ST_Transform(geom, %s))::json, {value} FROM {table} "
            "WHERE geom && ST_MakeEnvelope(%s, %s, %s, %s, 4326)"
        ).format(value=value, table=ident(table)),
        (epsg, west, south, east, north),
    )
    shapes = [(g, float(d)) for g, d in cur.fetchall() if g and d is not None]
    return rasterize_shapes(shapes, grid)


def burned_reference_layer(cur, table, grid: Grid):
    epsg = grid.crs.to_epsg()
    west, south, east, north = grid_bounds_wgs84(grid)
    cur.execute(
        sql.SQL(
            "SELECT ST_AsGeoJSON(ST_Transform(geom, %s))::json FROM {table} "
            "WHERE geom && ST_MakeEnvelope(%s, %s, %s, %s, 4326)"
        ).format(table=ident(table)),
        (epsg, west, south, east, north),
    )
    shapes = [(row[0], 1.0) for row in cur.fetchall() if row[0]]
    return rasterize_shapes(shapes, grid)


def hotspot_layer(cur, table, grid: Grid, start, end, radius_m):
    """Rasterise a buffer (geography, metres) around active-fire hotspots in the fire window."""
    epsg = grid.crs.to_epsg()
    west, south, east, north = grid_bounds_wgs84(grid, pad=0.02)
    cur.execute(
        sql.SQL(
            "SELECT ST_AsGeoJSON(ST_Transform(ST_Buffer(geom::geography, %s)::geometry, %s))::json "
            "FROM {table} WHERE acq_date BETWEEN %s AND %s "
            "AND geom && ST_MakeEnvelope(%s, %s, %s, %s, 4326)"
        ).format(table=ident(table)),
        (radius_m, epsg, start, end, west, south, east, north),
    )
    shapes = [(row[0], 1.0) for row in cur.fetchall() if row[0]]
    return rasterize_shapes(shapes, grid)


# --------------------------------------------------------------------------- #
# Features
# --------------------------------------------------------------------------- #
def mirbi(b):
    return 10.0 * b["B12"] - 9.8 * b["B11"] + 2.0


def bais2(b):
    inner = ratio(b["B06"] * b["B07"] * b["B8A"], b["B04"])
    left = 1.0 - np.sqrt(inner)
    right = ratio(b["B12"] - b["B8A"], np.sqrt(b["B12"] + b["B8A"])) + 1.0
    return (left * right).astype("float32")


def rvi(vv_db, vh_db):
    vv = np.power(10.0, vv_db / 10.0)
    vh = np.power(10.0, vh_db / 10.0)
    return ratio(4.0 * vh, vv + vh)


def make_features(pre, post, s1=None, extras=None):
    """Return an ordered {name: 2-D array} dict. The first five keep the original order."""
    layers = {
        "dNBR": norm_diff(pre["B08"], pre["B12"]) - norm_diff(post["B08"], post["B12"]),
        "NDVI_pre": norm_diff(pre["B08"], pre["B04"]),
        "NDVI_post": norm_diff(post["B08"], post["B04"]),
        "NBR_pre": norm_diff(pre["B08"], pre["B12"]),
        "NBR_post": norm_diff(post["B08"], post["B12"]),
    }

    def have(*bands):
        return all(band in pre and band in post for band in bands)

    if have("B8A", "B12"):
        layers["dNBR_8A"] = norm_diff(pre["B8A"], pre["B12"]) - norm_diff(post["B8A"], post["B12"])
    if have("B11", "B12"):
        layers["dNBR2"] = norm_diff(pre["B11"], pre["B12"]) - norm_diff(post["B11"], post["B12"])
        layers["dMIRBI"] = mirbi(post) - mirbi(pre)
    if have("B8A", "B05"):
        layers["dNDRE"] = norm_diff(pre["B8A"], pre["B05"]) - norm_diff(post["B8A"], post["B05"])
    if have("B04", "B06", "B07", "B8A", "B12"):
        layers["dBAIS2"] = bais2(post) - bais2(pre)

    if s1 is not None:
        layers["dVV_dB"] = s1["post"]["VV"] - s1["pre"]["VV"]
        layers["dVH_dB"] = s1["post"]["VH"] - s1["pre"]["VH"]
        layers["dRVI"] = rvi(s1["post"]["VV"], s1["post"]["VH"]) - rvi(
            s1["pre"]["VV"], s1["pre"]["VH"]
        )

    for name, values in (extras or {}).items():
        layers[name] = values

    return {name: values.astype("float32") for name, values in layers.items()}


def resolve_s2_inputs(args):
    """Resolve Sentinel-2 pre/post directories and optional filename prefixes (e.g. GEE flat folder)."""
    gee_dir = getattr(args, "gee_dir", None)
    if gee_dir is not None:
        if (gee_dir / "pre").is_dir() and (gee_dir / "post").is_dir():
            return gee_dir / "pre", gee_dir / "post", None, None, gee_dir
        if find_band_file(gee_dir, "B04", "pre") and find_band_file(gee_dir, "B04", "post"):
            return gee_dir, gee_dir, "pre", "post", gee_dir
        raise FileNotFoundError(
            f"GEE directory {gee_dir} does not contain pre_B4/post_B4 or pre/post subdirectories"
        )

    if args.pre_dir.exists() and args.post_dir.exists():
        return args.pre_dir, args.post_dir, None, None, args.pre_dir.parent

    parent = args.pre_dir.parent
    if find_band_file(parent, "B04", "pre") and find_band_file(parent, "B04", "post"):
        return parent, parent, "pre", "post", parent

    raise FileNotFoundError(
        f"Sentinel-2 directories not found: {args.pre_dir} / {args.post_dir}"
    )


def build_dataset(args, cur, issues):
    if not HAS_RASTERIO:
        raise RuntimeError("rasterio is required to read GeoTIFF rasters")

    pre_dir, post_dir, pre_prefix, post_prefix, base_dir = resolve_s2_inputs(args)

    grid = reference_grid(pre_dir, prefix=pre_prefix)
    pre, n_pre = load_s2_composite(pre_dir, grid, args, issues, prefix=pre_prefix)
    post, n_post = load_s2_composite(post_dir, grid, args, issues, prefix=post_prefix)
    groups = ["sentinel2"]

    s1 = None
    if args.s1_pre_dir and args.s1_post_dir:
        loaded = soft_call(
            None,
            issues,
            "Sentinel-1",
            lambda: {
                "pre": load_s1_composite(args.s1_pre_dir, grid, issues),
                "post": load_s1_composite(args.s1_post_dir, grid, issues),
            },
        )
        if loaded is not None:
            s1 = loaded
            groups.append("sentinel1")
    elif (
        find_band_file(base_dir, "VV", "s1_pre") is not None
        and find_band_file(base_dir, "VH", "s1_pre") is not None
        and find_band_file(base_dir, "VV", "s1_post") is not None
        and find_band_file(base_dir, "VH", "s1_post") is not None
    ):
        loaded = soft_call(
            None,
            issues,
            "Sentinel-1",
            lambda: {
                "pre": load_s1_flat(base_dir, "s1_pre", grid, issues),
                "post": load_s1_flat(base_dir, "s1_post", grid, issues),
            },
        )
        if loaded is not None:
            s1 = loaded
            groups.append("sentinel1")
    elif any(
        find_band_file(base_dir, polarisation, prefix) is not None
        for prefix in ("s1_pre", "s1_post")
        for polarisation in ("VV", "VH")
    ):
        note(issues, "Incomplete flat Sentinel-1 pre/post pair: both VV and VH are required")

    extras = {}
    dem_path = args.dem
    if dem_path is None:
        candidate = base_dir / "dem.tif"
        if candidate.exists():
            dem_path = candidate
    if dem_path is not None and dem_path.exists():
        terrain = soft_call(None, issues, "DEM", lambda: load_terrain(dem_path, grid))
        if terrain is not None:
            elev, slope = terrain
            if np.isfinite(elev).any() and np.isfinite(slope).any():
                if np.isnan(elev).any():
                    elev = np.where(np.isfinite(elev), elev, float(np.nanmedian(elev))).astype("float32")
                if np.isnan(slope).any():
                    slope = np.where(np.isfinite(slope), slope, float(np.nanmedian(slope))).astype("float32")
                extras["elevation_m"], extras["slope_deg"] = elev, slope
                groups.append("terrain")
            else:
                note(issues, f"DEM {dem_path.name} has no valid pixels: skipped")

    climate_path = args.climate
    if climate_path is None:
        for fname in ("climate.tif", "rain_post.tif"):
            candidate = base_dir / fname
            if candidate.exists():
                climate_path = candidate
                break
    if climate_path is not None and climate_path.exists():
        climate = soft_call(None, issues, "Climate", lambda: load_climate(climate_path, grid, issues))
        if climate:
            extras.update(climate)
            groups.append("climate")

    if cur is None:
        note(issues, "Offline (--no-db) mode: PostGIS layers (peat, hotspots, ...) skipped")
    elif grid.crs.to_epsg() is None:
        note(issues, "Raster CRS has no EPSG code: PostGIS layers (peat, hotspots, ...) skipped")
    else:
        if table_exists(cur, args.peat_table):
            layer = soft_call(
                cur, issues, "Peat layer",
                lambda: peat_layer(cur, args.peat_table, args.peat_depth_column, grid),
            )
            if layer is not None:
                extras["peat_depth" if args.peat_depth_column else "peat_present"] = layer
                groups.append("peat")
        if table_exists(cur, args.burned_ref_table):
            layer = soft_call(
                cur, issues, "Burned-area reference",
                lambda: burned_reference_layer(cur, args.burned_ref_table, grid),
            )
            if layer is not None:
                extras["in_burned_ref"] = layer
                groups.append("burned_reference")
        if table_exists(cur, args.hotspots_table):
            if args.fire_start and args.fire_end:
                layer = soft_call(
                    cur, issues, "Hotspots",
                    lambda: hotspot_layer(
                        cur, args.hotspots_table, grid,
                        args.fire_start, args.fire_end, args.hotspot_radius_m,
                    ),
                )
                if layer is not None:
                    extras["hotspot_near"] = layer
                    groups.append("hotspots")
            else:
                note(issues, "Hotspots table found but --fire-start/--fire-end not given: skipped")

    layers = make_features(pre, post, s1, extras)
    names = list(layers)
    features = np.stack(list(layers.values()), axis=-1)
    return features, names, groups, grid, {"s2_pre": n_pre, "s2_post": n_post}


# --------------------------------------------------------------------------- #
# Training samples
# --------------------------------------------------------------------------- #
def plot_label(attrs, cbi_breaks):
    value = attrs.get("severity_class")
    if value is not None:
        label = int(value)
    elif attrs.get("cbi") is not None:
        label = int(np.searchsorted(cbi_breaks, float(attrs["cbi"]), side="right"))
    else:
        return None
    return label if 0 <= label < len(SEVERITY_LABELS) else None


def load_field_samples(cur, table, features, valid, grid: Grid, block_m, cbi_breaks, issues):
    """Every field plot contributes the valid pixels of its 3x3 neighbourhood (GPS tolerance)."""
    epsg = grid.crs.to_epsg()
    cur.execute(
        sql.SQL(
            "SELECT to_jsonb(t) - 'geom', ST_X(ST_Transform(t.geom, %s)), "
            "ST_Y(ST_Transform(t.geom, %s)) FROM {table} AS t WHERE t.geom IS NOT NULL"
        ).format(table=ident(table)),
        (epsg, epsg),
    )
    step_x, step_y = block_step_in_grid_units(grid, block_m)
    height, width = grid.shape
    xs, ys, gs = [], [], []
    used = skipped = 0
    for attrs, px, py in cur.fetchall():
        label = plot_label(attrs or {}, cbi_breaks)
        if label is None:
            skipped += 1
            continue
        row, col = rowcol(grid.transform, px, py)
        row, col = int(np.asarray(row).item()), int(np.asarray(col).item())
        if not (0 <= row < height and 0 <= col < width):
            skipped += 1
            continue
        r0, r1 = max(row - 1, 0), min(row + 2, height)
        c0, c1 = max(col - 1, 0), min(col + 2, width)
        window_valid = valid[r0:r1, c0:c1]
        if not window_valid.any():
            skipped += 1
            continue
        block = features[r0:r1, c0:c1][window_valid]
        group_id = int(math.floor(px / step_x)) * 1_000_000 + int(math.floor(py / step_y))
        xs.append(block)
        ys.append(np.full(len(block), label, dtype=np.int64))
        gs.append(np.full(len(block), group_id, dtype=np.int64))
        used += 1
    if skipped:
        note(issues, f"{skipped} field plots ignored (no label, outside raster or no valid pixels)")
    if used == 0:
        return None
    return FieldSamples(np.concatenate(xs), np.concatenate(ys), np.concatenate(gs), used)


def proxy_samples(features, valid, grid: Grid, block_m, max_pixels):
    rows, cols = np.nonzero(valid)
    if len(rows) > max_pixels:
        pick = np.random.default_rng(42).choice(len(rows), max_pixels, replace=False)
        rows, cols = rows[pick], cols[pick]
    x = features[rows, cols]
    y = dnbr_labels(x[:, 0])
    step_x, step_y = block_step_in_grid_units(grid, block_m)
    block_px_x = max(1, int(round(step_x / abs(grid.transform.a))))
    block_px_y = max(1, int(round(step_y / abs(grid.transform.e))))
    groups = (rows // block_px_y).astype(np.int64) * 1_000_000 + (cols // block_px_x)
    return x, y, groups


# --------------------------------------------------------------------------- #
# Model
# --------------------------------------------------------------------------- #
def make_forest():
    return RandomForestClassifier(
        n_estimators=300,
        max_depth=16,
        class_weight="balanced",
        n_jobs=-1,
        random_state=42,
    )


def evaluate_and_fit(x, y, groups):
    """Spatial block cross-validation, then a final fit on all samples."""
    if len(np.unique(y)) < 2:
        raise ValueError("need at least two severity classes to train")
    n_splits = min(5, len(np.unique(groups)))
    if n_splits < 2:
        raise ValueError("need at least two spatial blocks for cross-validation")

    truth, predicted, confidence = [], [], []
    for train_idx, test_idx in GroupKFold(n_splits=n_splits).split(x, y, groups):
        if len(np.unique(y[train_idx])) < 2:
            continue
        fold = make_forest().fit(x[train_idx], y[train_idx])
        proba = fold.predict_proba(x[test_idx])
        truth.append(y[test_idx])
        predicted.append(fold.classes_[proba.argmax(axis=1)])
        confidence.append(proba.max(axis=1))
    if not truth:
        raise ValueError("cross-validation produced no usable folds")

    truth = np.concatenate(truth)
    predicted = np.concatenate(predicted)
    metrics = {
        "n_splits": n_splits,
        "accuracy": float(accuracy_score(truth, predicted)),
        "macro_f1": float(f1_score(truth, predicted, average="macro", zero_division=0)),
        "confidence": float(np.concatenate(confidence).mean()),
        "confusion_matrix": confusion_matrix(
            truth, predicted, labels=range(len(SEVERITY_LABELS))
        ).tolist(),
    }
    return make_forest().fit(x, y), metrics


def load_manifest(path):
    """Load GEE or open-data provenance (None when absent or unreadable)."""
    if path is None or not Path(path).exists():
        return None
    try:
        manifest = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise ValueError(f"Could not read manifest {path}: {error}") from error
    if not isinstance(manifest, dict):
        raise ValueError(f"Manifest {path} must contain a JSON object")
    return manifest


def resolve_manifest_path(args):
    explicit = getattr(args, "manifest", None)
    if explicit is not None:
        return explicit
    gee_dir = getattr(args, "gee_dir", None)
    if gee_dir is not None:
        candidate = gee_dir / "manifest.json"
        return candidate if candidate.exists() else None
    roots = []
    if getattr(args, "pre_dir", None) is not None:
        roots.append(args.pre_dir.parent)
    for root in roots:
        candidate = root / "manifest.json"
        if candidate.exists():
            return candidate
    return Path("ml_pipeline/data/manifest.json")


def feature_group(name):
    if name.startswith(("dVV", "dVH", "dRVI")):
        return "sentinel1"
    if name in ("elevation_m", "slope_deg"):
        return "terrain"
    if name in ("peat_present", "peat_depth"):
        return "peat"
    if name in ("hotspot_near", "in_burned_ref"):
        return "fire_reference"
    if name.startswith(("rain_", "temperature_", "total_precipitation", "climate_")):
        return "climate"
    return "sentinel2"


def untrained_metadata(reason, issues):
    """Honest metadata when no model could be trained (no invented metrics)."""
    return {
        "model": "Random Forest",
        "status": "fallback_not_trained",
        "reason": reason,
        "label_source": None,
        "accuracy_percent": None,
        "macro_f1_percent": None,
        "validation": None,
        "training_target": None,
        "metric_note": None,
        "confidence_score": None,
        "class_labels": SEVERITY_LABELS,
        "confusion_matrix": None,
        "feature_importance": [],
        "feature_names": [],
        "feature_groups": [],
        "data_sources": None,
        "warnings": list(issues),
    }


def run_pipeline(args, cur, issues):
    if not HAS_SKLEARN:
        raise RuntimeError("scikit-learn is not installed")

    manifest = load_manifest(resolve_manifest_path(args))
    if manifest is None:
        note(issues, "No data manifest found: data provenance is not recorded for this run")
    features, names, groups_used, grid, scenes = build_dataset(args, cur, issues)
    valid = np.isfinite(features).all(axis=-1)
    if not valid.any():
        reason = "no pixel has valid values for every feature"
        note(issues, f"No model was trained ({reason}); zones use the dNBR threshold fallback.")
        return None, features, valid, grid, names, untrained_metadata(reason, issues)

    field = None
    if cur is not None and grid.crs.to_epsg() is not None and table_exists(cur, args.field_plots_table):
        field = soft_call(
            cur, issues, "Field plots",
            lambda: load_field_samples(
                cur, args.field_plots_table, features, valid, grid,
                args.block_size_m, args.cbi_breaks, issues,
            ),
        )

    if (
        field is not None
        and field.plots >= args.min_field_plots
        and len(np.unique(field.y)) >= 2
    ):
        x, y, groups = field.x, field.y, field.groups
        label_source = "field_plots"
        n_plots = field.plots
    else:
        if field is not None:
            note(
                issues,
                f"Only {field.plots} usable field plots with "
                f"{len(np.unique(field.y))} severity classes "
                f"(need >= {args.min_field_plots} plots and >= 2 classes)",
            )
        else:
            note(issues, f"No usable field plots in '{args.field_plots_table}'")
        note(
            issues,
            "Training on dNBR proxy labels: the reported accuracy is agreement with "
            "dNBR thresholds, not accuracy against real burn severity",
        )
        x, y, groups = proxy_samples(
            features, valid, grid, args.block_size_m, args.max_train_pixels
        )
        label_source = "dnbr_proxy"
        n_plots = 0

    model, metrics = evaluate_and_fit(x, y, groups)

    if label_source == "field_plots":
        target = "Field-verified severity plots"
        target_text = "against field-verified plots"
        metric_note = (
            "Accuracy on held-out spatial blocks of field plots; "
            "reliability depends on the number and spread of plots."
        )
    else:
        target = "dNBR severity thresholds; not field-verified labels"
        target_text = "against dNBR-threshold proxy labels"
        metric_note = "Measures agreement with dNBR thresholds, not real-world accuracy."

    metadata = {
        "model": "Random Forest",
        "status": "trained",
        "label_source": label_source,
        "accuracy_percent": round(metrics["accuracy"] * 100, 2),
        "macro_f1_percent": round(metrics["macro_f1"] * 100, 2),
        "validation": (
            f"Spatial block {metrics['n_splits']}-fold cross-validation "
            f"({args.block_size_m:.0f} m blocks) {target_text}"
        ),
        "training_target": target,
        "metric_note": metric_note,
        "confidence_score": round(metrics["confidence"], 4),
        "class_labels": SEVERITY_LABELS,
        "confusion_matrix": metrics["confusion_matrix"],
        "feature_importance": [
            {"feature": name, "importance": round(float(value), 6)}
            for name, value in zip(names, model.feature_importances_)
        ],
        "feature_groups_by_name": {name: feature_group(name) for name in names},
        "feature_names": names,
        "feature_groups": groups_used,
        "n_training_samples": int(len(y)),
        "n_field_plots": n_plots,
        "scenes": scenes,
        "data_sources": manifest.get("sources") if manifest else None,
        "manifest": manifest,
        "warnings": list(issues),
    }
    return model, features, valid, grid, names, metadata


# --------------------------------------------------------------------------- #
# PostGIS storage
# --------------------------------------------------------------------------- #
def connect(database_url: str, retries: int = 10, delay: float = 3.0):
    """Connect with retries, since the DB container may still be starting."""
    last_error = None
    for attempt in range(1, retries + 1):
        try:
            return psycopg2.connect(database_url)
        except psycopg2.OperationalError as error:
            last_error = error
            print(f"Database not ready (attempt {attempt}/{retries}): {str(error).strip()}")
            time.sleep(delay)
    raise last_error


def seed_zones_if_empty(cur, zones_path: Path):
    """Import the GeoJSON zones once, only when burn_zones is still empty."""
    cur.execute("SELECT count(*) FROM burn_zones")
    if cur.fetchone()[0] > 0:
        return
    if not zones_path.exists():
        raise FileNotFoundError(
            f"burn_zones is empty and seed file {zones_path} was not found"
        )

    zones = json.loads(zones_path.read_text(encoding="utf-8"))
    if zones.get("type") != "FeatureCollection" or not zones.get("features"):
        raise ValueError(f"{zones_path} must contain a non-empty GeoJSON FeatureCollection")

    rows = []
    for feature in zones["features"]:
        properties = feature.get("properties") or {}
        zone_id = properties.get("id", feature.get("id"))
        if zone_id is None or not feature.get("geometry"):
            print(f"Warning: skipping zone without id or geometry: {properties}")
            continue
        rows.append((str(zone_id), json.dumps(feature["geometry"]), Json(properties)))

    execute_values(
        cur,
        "INSERT INTO burn_zones (id, geom, properties) VALUES %s ON CONFLICT (id) DO NOTHING",
        rows,
        template="(%s, ST_SetSRID(ST_GeomFromGeoJSON(%s), 4326), %s)",
    )
    print(f"Seeded {len(rows)} zones into burn_zones from {zones_path}")


def save_model_run(cur, metadata) -> int:
    cur.execute(
        "INSERT INTO model_runs (status, metadata) VALUES (%s, %s) RETURNING id",
        (metadata["status"], Json(metadata)),
    )
    return cur.fetchone()[0]


def predict_zone(
    zone_id, geometry, features, valid, model, transform, index,
    area_ha=None, pixel_areas_ha=None,
):
    """Classify every pixel in the zone and average the class probabilities."""
    try:
        inside = geometry_mask(
            [geometry], out_shape=valid.shape, transform=transform, invert=True
        )
    except ValueError as error:
        print(f"Warning: zone {zone_id} could not be rasterised: {error}")
        return None

    zone_pixels = inside & valid
    if not zone_pixels.any():
        return None

    pixels = features[zone_pixels]
    n_classes = len(model.classes_)
    proba_sum = np.zeros(n_classes)
    vote_counts = np.zeros(n_classes)
    predicted_pixels = []
    for start in range(0, len(pixels), 200_000):
        proba = model.predict_proba(pixels[start:start + 200_000])
        class_indices = proba.argmax(axis=1)
        proba_sum += proba.sum(axis=0)
        vote_counts += np.bincount(class_indices, minlength=n_classes)
        predicted_pixels.append(model.classes_[class_indices].astype("int16"))

    mean_proba = proba_sum / len(pixels)
    best = int(mean_proba.argmax())
    predicted_class = int(model.classes_[best])
    pixel_classes = np.concatenate(predicted_pixels)
    share = np.zeros(len(SEVERITY_LABELS))
    share[model.classes_.astype(int)] = vote_counts / len(pixels)
    mean = pixels.mean(axis=0)
    std = pixels.std(axis=0)
    feature_means = {
        name: {
            "mean": round(float(mean[idx]), 6),
            "std": round(float(std[idx]), 6),
        }
        for name, idx in index.items()
    }

    zone_rows, _ = np.nonzero(zone_pixels)
    area_by_class = {}
    if pixel_areas_ha is not None:
        pixel_areas = pixel_areas_ha[zone_rows]
        area_by_class = {
            str(class_id): round(
                float(pixel_areas[pixel_classes == class_id].sum()), 6
            )
            for class_id in range(len(SEVERITY_LABELS))
        }

    patch = {
        "nbr_pre": round(float(mean[index["NBR_pre"]]), 6),
        "nbr_post": round(float(mean[index["NBR_post"]]), 6),
        "dnbr": round(float(mean[index["dNBR"]]), 6),
        "dnbr_mean": round(float(mean[index["dNBR"]]), 6),
        "ndvi": round(float(mean[index["NDVI_post"]]), 6),
        "ndvi_pre_mean": round(float(mean[index["NDVI_pre"]]), 6),
        "ndvi_post_mean": round(float(mean[index["NDVI_post"]]), 6),
        "severity_class": predicted_class,
        "severity": SEVERITY_LABELS[predicted_class],
        "severity_label": SEVERITY_LABELS[predicted_class],
        "predicted_severity": SEVERITY_LABELS[predicted_class],
        "priority": severity_to_priority(SEVERITY_LABELS[predicted_class]),
        "model_confidence": round(float(mean_proba[best]), 4),
        "class_probabilities": {
            str(int(class_id)): round(float(probability), 6)
            for class_id, probability in zip(model.classes_, mean_proba)
        },
        "class_share": [round(float(v), 4) for v in share],
        "feature_means": feature_means,
        "area_by_class_ha": area_by_class,
        "area_ha": round(float(area_ha), 6) if area_ha is not None else round(
            sum(area_by_class.values()), 6
        ),
        "pixel_count": int(len(pixels)),
        "prediction_source": "random_forest",
    }
    for name in ("elevation_m", "slope_deg", "rain_post_mm"):
        if name in index:
            patch[name] = round(float(mean[index[name]]), 2)
    return patch


def threshold_fallback(properties):
    """Used when a zone cannot be predicted by the model (no overlap / no model)."""
    raw_dnbr = properties.get("dnbr")
    predicted_class = dnbr_to_class(float(raw_dnbr if raw_dnbr is not None else 0.35))
    sev = SEVERITY_LABELS[predicted_class]
    return {
        "severity_class": predicted_class,
        "severity": sev,
        "severity_label": sev,
        "predicted_severity": sev,
        "priority": severity_to_priority(sev),
        "model_confidence": None,
        "prediction_source": "dnbr_threshold_fallback",
    }


def gee_file(args, argument, candidates):
    explicit = getattr(args, argument, None)
    if explicit is not None:
        return explicit
    roots = []
    if getattr(args, "gee_dir", None) is not None:
        roots.append(args.gee_dir)
    elif getattr(args, "pre_dir", None) is not None:
        roots.append(args.pre_dir.parent)
    for root in roots:
        for name in candidates:
            path = root / name
            if path.exists():
                return path
    return None


def import_burned_area_ref(cur, path: Path):
    """Upsert GEE MCD64A1 GeoJSON polygons into the burned-area reference table."""
    payload = json.loads(path.read_text(encoding="utf-8-sig"))
    features = payload.get("features") if payload.get("type") == "FeatureCollection" else [payload]
    file_hash = hashlib.sha256(path.read_bytes()).hexdigest()[:10]
    imported = 0
    for idx, feature in enumerate(features or [], start=1):
        geometry = feature.get("geometry")
        if not geometry:
            continue
        properties = feature.get("properties") or {}
        ref_id = str(properties.get("id") or feature.get("id") or f"gee-{file_hash}-{idx}")
        cur.execute(
            """
            INSERT INTO burned_area_ref (id, geom, properties, source)
            VALUES (
                %s,
                ST_SetSRID(ST_GeomFromGeoJSON(%s), 4326),
                %s,
                %s
            )
            ON CONFLICT (id) DO UPDATE SET
                geom = EXCLUDED.geom,
                properties = EXCLUDED.properties,
                source = EXCLUDED.source
            """,
            (
                ref_id, json.dumps(geometry), Json(properties),
                str(properties.get("source") or "GEE_MCD64A1"),
            ),
        )
        imported += 1
    print(f"Imported {imported} burned-area reference feature(s) from {path}")
    return imported


def import_hotspots(cur, path: Path):
    """Import GEE GeoJSON points or coordinate CSV rows into the PostGIS hotspots table."""
    if path.suffix.lower() == ".csv":
        rows = list(csv.DictReader(path.read_text(encoding="utf-8-sig").splitlines()))
    else:
        payload = json.loads(path.read_text(encoding="utf-8-sig"))
        features = payload.get("features") if payload.get("type") == "FeatureCollection" else [payload]
        rows = []
        for feature in features or []:
            properties = dict(feature.get("properties") or {})
            geometry = feature.get("geometry") or {}
            coords = geometry.get("coordinates") or []
            if geometry.get("type") == "Point" and len(coords) >= 2:
                properties.setdefault("longitude", coords[0])
                properties.setdefault("latitude", coords[1])
            rows.append(properties)

    imported = 0
    for row in rows:
        try:
            longitude = float(row["longitude"])
            latitude = float(row["latitude"])
            acquired = str(row["acq_date"])[:10]
            confidence = row.get("confidence")
            frp = float(row["frp"]) if row.get("frp") not in (None, "") else None
        except (KeyError, TypeError, ValueError):
            continue
        if not (-180 <= longitude <= 180 and -90 <= latitude <= 90):
            continue
        cur.execute(
            """
            INSERT INTO hotspots (
                geom, latitude, longitude, acq_date, acq_time, satellite, instrument,
                confidence, frp, daynight, source
            )
            VALUES (
                ST_SetSRID(ST_MakePoint(%s, %s), 4326),
                %s, %s, %s::date, %s, %s, %s, %s, %s, %s, %s
            )
            ON CONFLICT DO NOTHING
            """,
            (
                longitude, latitude, latitude, longitude, acquired,
                row.get("acq_time") or "", row.get("satellite"),
                row.get("instrument"), str(confidence) if confidence is not None else None,
                frp, row.get("daynight"), row.get("source") or "GEE_FIRMS",
            ),
        )
        imported += cur.rowcount
    print(f"Imported {imported} hotspot(s) from {path}")
    return imported


def resolve_burn_events_path(args):
    if getattr(args, "burn_events", None) is not None:
        return args.burn_events
    search_roots = (
        [args.gee_dir]
        if getattr(args, "gee_dir", None) is not None
        else [args.pre_dir.parent] if args.pre_dir is not None else []
    )
    for root in search_roots:
        for fname in ("kebakaran_poligon.geojson", "kebakaran_terdeteksi.csv"):
            candidate = root / fname
            if candidate.exists():
                return candidate
    return None


def import_gee_burn_events(cur, path: Path, issues):
    """Import GEE burn event detections (GeoJSON or CSV) into burn_events, zones, and burn_zones."""
    if not path.exists():
        note(issues, f"Burn events file {path} not found: skipped")
        return 0
    if not (table_exists(cur, "burn_events") and table_exists(cur, "zones")):
        note(issues, "burn_events/zones tables not available: burn event import skipped")
        return 0

    raw_bytes = path.read_bytes()
    file_hash = hashlib.sha256(raw_bytes).hexdigest()[:8]
    imported = 0

    if path.suffix.lower() == ".csv":
        text = raw_bytes.decode("utf-8-sig")
        reader = csv.DictReader(text.splitlines())
        for idx, row in enumerate(reader, start=1):
            try:
                yr = int(float(row.get("yr") or 2023))
                lon = float(row["lon"])
                lat = float(row["lat"])
                area_ha = max(float(row.get("area_ha") or 314.16), 1.0)
            except (KeyError, ValueError, TypeError):
                continue
            if not (94.0 <= lon <= 142.0 and -12.0 <= lat <= 7.0):
                continue
            start_date = row.get("tgl_awal") or None
            end_date = row.get("tgl_akhir") or None
            radius_m = max(math.sqrt(area_ha * 10000.0 / math.pi), 100.0)
            event_id = f"EVT-{yr}-{file_hash}-{idx:03d}"

            cur.execute(
                """
                INSERT INTO burn_events (id, geom, centroid, area_ha, fire_start, fire_end, year, source)
                VALUES (
                    %s,
                    ST_Multi(ST_Buffer(ST_SetSRID(ST_MakePoint(%s, %s), 4326)::geography, %s)::geometry),
                    ST_SetSRID(ST_MakePoint(%s, %s), 4326),
                    %s, %s, %s, %s, 'MODIS/061/MCD64A1'
                )
                ON CONFLICT (id) DO UPDATE SET
                    geom = EXCLUDED.geom,
                    centroid = EXCLUDED.centroid,
                    area_ha = EXCLUDED.area_ha,
                    fire_start = EXCLUDED.fire_start,
                    fire_end = EXCLUDED.fire_end,
                    year = EXCLUDED.year,
                    updated_at = NOW()
                """,
                (event_id, lon, lat, radius_m, lon, lat, area_ha, start_date, end_date, yr),
            )
            zone_id = f"{event_id}-001"
            cur.execute(
                """
                INSERT INTO zones (id, name, geom, geometry_geojson, area_ha, observed_at, origin, event_id)
                SELECT %s, %s, geom, ST_AsGeoJSON(geom)::jsonb, area_ha, %s, 'gee_import', %s
                FROM burn_events WHERE id = %s
                ON CONFLICT (id) DO UPDATE SET
                    geom = EXCLUDED.geom,
                    geometry_geojson = EXCLUDED.geometry_geojson,
                    area_ha = EXCLUDED.area_ha,
                    observed_at = COALESCE(EXCLUDED.observed_at, zones.observed_at),
                    origin = 'gee_import',
                    event_id = EXCLUDED.event_id,
                    updated_at = NOW()
                """,
                (zone_id, f"Zona Kejadian {event_id}", end_date, event_id, event_id),
            )
            cur.execute(
                """
                INSERT INTO burn_zones (id, geom, properties)
                SELECT id, geom, jsonb_build_object(
                    'id', id, 'name', name, 'area_ha', area_ha,
                    'origin', origin, 'event_id', event_id
                )
                FROM zones WHERE id = %s
                ON CONFLICT (id) DO UPDATE SET
                    geom = EXCLUDED.geom,
                    properties = burn_zones.properties || EXCLUDED.properties,
                    updated_at = NOW()
                """,
                (zone_id,),
            )
            imported += 1
    else:
        payload = json.loads(raw_bytes.decode("utf-8"))
        features = payload.get("features") if payload.get("type") == "FeatureCollection" else [payload]
        for idx, feature in enumerate(features or [], start=1):
            geom = feature.get("geometry")
            props = feature.get("properties") or {}
            if not geom:
                continue
            yr = int(props.get("yr") or 2023)
            start_date = props.get("tgl_awal") or None
            end_date = props.get("tgl_akhir") or None
            event_id = f"EVT-{yr}-{file_hash}-{idx:03d}"
            geom_str = json.dumps(geom)

            cur.execute(
                """
                INSERT INTO burn_events (id, geom, centroid, area_ha, fire_start, fire_end, year, source)
                VALUES (
                    %s,
                    ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(%s), 4326)), 3)),
                    ST_Centroid(ST_SetSRID(ST_GeomFromGeoJSON(%s), 4326)),
                    GREATEST(ST_Area(ST_SetSRID(ST_GeomFromGeoJSON(%s), 4326)::geography) / 10000.0, 0.01),
                    %s, %s, %s, 'MODIS/061/MCD64A1'
                )
                ON CONFLICT (id) DO UPDATE SET
                    geom = EXCLUDED.geom,
                    centroid = EXCLUDED.centroid,
                    area_ha = EXCLUDED.area_ha,
                    fire_start = EXCLUDED.fire_start,
                    fire_end = EXCLUDED.fire_end,
                    year = EXCLUDED.year,
                    updated_at = NOW()
                """,
                (event_id, geom_str, geom_str, geom_str, start_date, end_date, yr),
            )
            cur.execute("DELETE FROM zones WHERE event_id = %s", (event_id,))
            cur.execute("DELETE FROM burn_zones WHERE properties->>'event_id' = %s", (event_id,))
            cur.execute(
                """
                WITH clipped AS (
                    SELECT (ST_Dump(ST_Intersection(e.geom, g.geom))).geom AS geom
                    FROM burn_events e
                    CROSS JOIN LATERAL ST_SquareGrid(0.015, e.geom) g
                    WHERE e.id = %s
                ),
                valid_cells AS (
                    SELECT ST_CollectionExtract(ST_MakeValid(geom), 3) AS geom
                    FROM clipped
                    WHERE ST_GeometryType(geom) IN ('ST_Polygon', 'ST_MultiPolygon')
                      AND (ST_Area(geom::geography) / 10000.0) >= 20.0
                ),
                numbered AS (
                    SELECT
                        %s || '-' || LPAD(row_number() OVER ()::text, 3, '0') AS zid,
                        geom,
                        ST_Area(geom::geography) / 10000.0 AS area_ha
                    FROM valid_cells
                    LIMIT 200
                )
                INSERT INTO zones (id, name, geom, geometry_geojson, area_ha, observed_at, origin, event_id)
                SELECT zid, 'Zona ' || zid, geom, ST_AsGeoJSON(geom)::jsonb, area_ha, %s, 'gee_import', %s
                FROM numbered
                ON CONFLICT (id) DO UPDATE SET
                    geom = EXCLUDED.geom,
                    geometry_geojson = EXCLUDED.geometry_geojson,
                    area_ha = EXCLUDED.area_ha,
                    observed_at = COALESCE(EXCLUDED.observed_at, zones.observed_at),
                    origin = 'gee_import',
                    event_id = EXCLUDED.event_id,
                    updated_at = NOW()
                """,
                (event_id, event_id, end_date, event_id),
            )
            cur.execute(
                """
                INSERT INTO burn_zones (id, geom, properties)
                SELECT id, geom, jsonb_build_object(
                    'id', id, 'name', name, 'area_ha', area_ha,
                    'origin', origin, 'event_id', event_id
                )
                FROM zones WHERE event_id = %s
                ON CONFLICT (id) DO UPDATE SET
                    geom = EXCLUDED.geom,
                    properties = burn_zones.properties || EXCLUDED.properties,
                    updated_at = NOW()
                """,
                (event_id,),
            )
            imported += 1

    print(f"Imported {imported} GEE burn event(s) from {path}")
    return imported


def sync_zones_and_predictions(cur, run_id, patch_items):
    """Sync ML zone predictions & terrain/climate metrics into zones and zone_predictions tables."""
    if not patch_items:
        return
    if table_exists(cur, "zones"):
        for zone_id, patch in patch_items:
            cur.execute(
                """
                UPDATE zones SET
                    nbr_pre = COALESCE(%s, nbr_pre),
                    nbr_post = COALESCE(%s, nbr_post),
                    dnbr = COALESCE(%s, dnbr),
                    ndvi = COALESCE(%s, ndvi),
                    severity = COALESCE(%s, severity),
                    priority = COALESCE(%s, priority),
                    model_confidence = COALESCE(%s, model_confidence),
                    elevation_m = COALESCE(%s, elevation_m),
                    slope_deg = COALESCE(%s, slope_deg),
                    rain_post_mm = COALESCE(%s, rain_post_mm),
                    prediction_source = COALESCE(%s, prediction_source),
                    model_run_id = %s,
                    pixel_count = COALESCE(%s, pixel_count),
                    class_share = COALESCE(%s::jsonb, class_share),
                    updated_at = NOW()
                WHERE id = %s
                """,
                (
                    patch.get("nbr_pre"),
                    patch.get("nbr_post"),
                    patch.get("dnbr"),
                    patch.get("ndvi"),
                    patch.get("severity"),
                    patch.get("priority"),
                    patch.get("model_confidence"),
                    patch.get("elevation_m"),
                    patch.get("slope_deg"),
                    patch.get("rain_post_mm"),
                    patch.get("prediction_source"),
                    run_id,
                    patch.get("pixel_count"),
                    json.dumps(patch["class_share"]) if patch.get("class_share") is not None else None,
                    zone_id,
                ),
            )
    if table_exists(cur, "zone_predictions"):
        cur.execute(
            "SELECT column_name FROM information_schema.columns "
            "WHERE table_schema = current_schema() AND table_name = 'zone_predictions'"
        )
        columns = {row[0] for row in cur.fetchall()}
        legacy = "model_run_id" in columns
        for zone_id, patch in patch_items:
            if legacy:
                cur.execute(
                    """
                    INSERT INTO zone_predictions (
                        zone_id, run_id, model_run_id, predicted_class, severity_label,
                        severity_class, confidence, class_probabilities, feature_means,
                        class_share, pixel_count, mean_dnbr, prediction_source
                    )
                    SELECT %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s
                    WHERE EXISTS (SELECT 1 FROM burn_zones WHERE id = %s)
                      AND EXISTS (SELECT 1 FROM zones WHERE id = %s)
                    """,
                    (
                        zone_id, run_id, run_id, patch.get("severity_class"),
                        patch.get("severity_label"), patch.get("severity_label"),
                        patch.get("model_confidence"),
                        Json(patch.get("class_probabilities", {})),
                        Json(patch.get("feature_means", {})),
                        Json(patch.get("class_share", [])), patch.get("pixel_count"),
                        patch.get("dnbr"), patch.get("prediction_source", "random_forest"),
                        zone_id, zone_id,
                    ),
                )
            else:
                cur.execute(
                    """
                    INSERT INTO zone_predictions (
                        zone_id, run_id, predicted_class, severity_label, confidence,
                        class_probabilities, feature_means, pixel_count
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                    """,
                    (
                        zone_id, run_id, patch.get("severity_class"),
                        patch.get("severity_label"), patch.get("model_confidence"),
                        Json(patch.get("class_probabilities", {})),
                        Json(patch.get("feature_means", {})), patch.get("pixel_count"),
                    ),
                )


def classify_zones(cur, run_id, features, valid, model, grid, names):
    epsg = grid.crs.to_epsg() if grid is not None else None
    can_predict = (
        HAS_RASTERIO
        and model is not None
        and features is not None
        and valid is not None
        and epsg is not None
    )
    index = {name: i for i, name in enumerate(names)}
    pixel_areas = pixel_area_ha_by_row(grid) if can_predict else None

    if can_predict and grid is not None:
        # PostGIS reprojects the zone polygons into the raster CRS (e.g. UTM 49S).
        cur.execute(
            "SELECT id, ST_AsGeoJSON(ST_Transform(geom, %s))::json, properties, "
            "ST_Area(geom::geography) / 10000.0 "
            "FROM burn_zones ORDER BY id",
            (epsg,),
        )
    else:
        cur.execute(
            "SELECT id, NULL, properties, "
            "COALESCE(area_ha, ST_Area(geom::geography) / 10000.0) FROM burn_zones ORDER BY id"
        )
    rows = cur.fetchall()

    patches = []
    patch_items = []
    for zone_id, projected, properties, area_ha in rows:
        patch = None
        if projected is not None:
            patch = predict_zone(
                zone_id, projected, features, valid, model, grid.transform, index,
                area_ha=area_ha, pixel_areas_ha=pixel_areas,
            )
        if patch is None:
            patch = threshold_fallback(properties or {})
            patch["area_ha"] = float(area_ha) if area_ha is not None else None
            patch["pixel_count"] = 0
            patch["feature_means"] = {}
            patch["area_by_class_ha"] = {}
        patch["model_run_id"] = run_id
        patches.append((zone_id, Json(patch)))
        patch_items.append((zone_id, patch))

    if patches:
        execute_values(
            cur,
            "UPDATE burn_zones AS z "
            "SET properties = z.properties || v.patch, "
            "area_ha = COALESCE((v.patch->>'area_ha')::double precision, z.area_ha), "
            "dnbr_mean = COALESCE((v.patch->>'dnbr_mean')::double precision, z.dnbr_mean), "
            "ndvi_pre_mean = COALESCE((v.patch->>'ndvi_pre_mean')::double precision, z.ndvi_pre_mean), "
            "ndvi_post_mean = COALESCE((v.patch->>'ndvi_post_mean')::double precision, z.ndvi_post_mean), "
            "severity_class = COALESCE((v.patch->>'severity_class')::integer, z.severity_class), "
            "severity_label = COALESCE(v.patch->>'severity_label', z.severity_label), "
            "model_confidence = COALESCE((v.patch->>'model_confidence')::double precision, z.model_confidence), "
            "pixel_count = COALESCE((v.patch->>'pixel_count')::integer, z.pixel_count), "
            "last_run_id = v.run_id, updated_at = now() "
            "FROM (VALUES %s) AS v(id, patch, run_id) WHERE z.id = v.id",
            [(zone_id, patch, run_id) for zone_id, patch in patches],
            template="(%s, %s::jsonb, %s)",
        )
        sync_zones_and_predictions(cur, run_id, patch_items)
    print(f"Updated {len(patches)} zones in burn_zones (model run {run_id})")


def classify_zones_offline(zones_path: Path, output_path: Path, features, valid, model, grid, names):
    """Classify zones from GeoJSON in memory when --no-db is enabled."""
    if not zones_path.exists():
        raise FileNotFoundError(f"Zones file not found: {zones_path}")
    collection = json.loads(zones_path.read_text(encoding="utf-8"))
    index = {name: i for i, name in enumerate(names)}
    can_predict = HAS_RASTERIO and model is not None and features is not None and valid is not None and grid is not None
    pixel_areas = pixel_area_ha_by_row(grid) if can_predict else None

    for feature in collection.get("features", []):
        props = feature.get("properties") or {}
        zone_id = str(props.get("id", feature.get("id") or "zone"))
        geom = feature.get("geometry")
        patch = None
        if can_predict and geom is not None:
            projected = (
                transform_geom("EPSG:4326", grid.crs, geom)
                if grid.crs.to_string() != "EPSG:4326"
                else geom
            )
            patch = predict_zone(
                zone_id, projected, features, valid, model, grid.transform, index,
                area_ha=props.get("area_ha"), pixel_areas_ha=pixel_areas,
            )
        if patch is None:
            patch = threshold_fallback(props)
        patch["model_run_id"] = None
        props.update(patch)
        feature["properties"] = props

    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(
        json.dumps(collection, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    print(f"Updated {len(collection.get('features', []))} zones offline -> {output_path}")


def zone_elevation_window(geometry, elevation, grid):
    if grid.crs is None:
        return None

    inside = geometry_mask(
        [geometry], out_shape=elevation.shape, transform=grid.transform, invert=True
    )
    mask = inside & np.isfinite(elevation)
    rows, cols = np.nonzero(mask)
    if not len(rows):
        return None

    row_start, row_end = int(rows.min()), int(rows.max())
    col_start, col_end = int(cols.min()), int(cols.max())
    values = elevation[row_start:row_end + 1, col_start:col_end + 1].copy()
    values[~mask[row_start:row_end + 1, col_start:col_end + 1]] = np.nan
    return values, row_start, col_start


def elevation_heatmap_payload(zone_id, geometry, elevation, grid, max_dimension=64):
    window = zone_elevation_window(geometry, elevation, grid)
    if window is None:
        return None
    values, row_start, col_start = window
    row_end = row_start + values.shape[0] - 1
    col_end = col_start + values.shape[1] - 1

    row_indices = np.linspace(
        0, values.shape[0] - 1, min(max_dimension, values.shape[0]), dtype=int
    )
    col_indices = np.linspace(
        0, values.shape[1] - 1, min(max_dimension, values.shape[1]), dtype=int
    )
    values = values[np.ix_(row_indices, col_indices)]

    x0, y0 = grid.transform @ (col_start, row_start)
    x1, y1 = grid.transform @ (col_end + 1, row_end + 1)
    west, south, east, north = transform_bounds(
        grid.crs,
        "EPSG:4326",
        min(x0, x1),
        min(y0, y1),
        max(x0, x1),
        max(y0, y1),
    )
    finite = values[np.isfinite(values)]
    return {
        "zone_id": str(zone_id),
        "width": int(values.shape[1]),
        "height": int(values.shape[0]),
        "bounds": [west, south, east, north],
        "min_elevation_m": round(float(finite.min()), 2),
        "max_elevation_m": round(float(finite.max()), 2),
        "values": [
            [round(float(value), 2) if np.isfinite(value) else None for value in row]
            for row in values
        ],
    }


def write_zone_elevation_raster(zone_id, geometry, elevation, grid, output_dir):
    window = zone_elevation_window(geometry, elevation, grid)
    if window is None:
        return None
    values, row_start, col_start = window
    raster_path = output_dir / f"elevation_{zone_id}.tif"
    temporary_path = raster_path.with_suffix(".tmp")
    profile = {
        "driver": "GTiff",
        "height": int(values.shape[0]),
        "width": int(values.shape[1]),
        "count": 1,
        "dtype": "float32",
        "crs": grid.crs,
        "transform": grid.transform @ Affine.translation(col_start, row_start),
        "nodata": np.nan,
        "compress": "deflate",
        "tiled": True,
    }
    with rasterio.open(temporary_path, "w", **profile) as destination:
        destination.set_band_description(1, "elevation_m")
        destination.write(values.astype("float32"), 1)
    temporary_path.replace(raster_path)
    return raster_path.name


def export_elevation_heatmaps(zones_path, features, grid, names, output_dir):
    output_dir.mkdir(parents=True, exist_ok=True)
    available = {}
    rasters = {}
    index = {name: i for i, name in enumerate(names)}

    if (
        HAS_RASTERIO
        and features is not None
        and grid is not None
        and grid.crs is not None
        and "elevation_m" in index
        and zones_path.is_file()
    ):
        collection = json.loads(zones_path.read_text(encoding="utf-8"))
        elevation = features[..., index["elevation_m"]]
        for feature in collection.get("features", []):
            zone_id = str((feature.get("properties") or {}).get("id", feature.get("id", "")))
            if not re.fullmatch(r"[A-Za-z0-9_-]+", zone_id):
                continue
            geometry = feature.get("geometry")
            if geometry is None:
                continue
            projected = (
                transform_geom("EPSG:4326", grid.crs, geometry)
                if grid.crs.to_string() != "EPSG:4326"
                else geometry
            )
            payload = elevation_heatmap_payload(zone_id, projected, elevation, grid)
            if payload is None:
                continue

            raster_filename = write_zone_elevation_raster(
                zone_id, projected, elevation, grid, output_dir
            )
            if raster_filename is None:
                continue
            filename = f"elevation_{zone_id}.json"
            target = output_dir / filename
            temporary = target.with_suffix(".tmp")
            temporary.write_text(
                json.dumps(payload, separators=(",", ":"), allow_nan=False),
                encoding="utf-8",
            )
            temporary.replace(target)
            available[zone_id] = filename
            rasters[zone_id] = raster_filename

    manifest = {"schema_version": 1, "zones": available, "rasters": rasters}
    manifest_path = output_dir / "manifest.json"
    temporary_manifest = manifest_path.with_suffix(".tmp")
    temporary_manifest.write_text(
        json.dumps(manifest, separators=(",", ":"), ensure_ascii=False),
        encoding="utf-8",
    )
    temporary_manifest.replace(manifest_path)
    return len(available)


def store_feature_importances(cur, run_id, metadata):
    rows = []
    ranked = sorted(
        metadata.get("feature_importance", []),
        key=lambda item: float(item["importance"]),
        reverse=True,
    )
    for rank, item in enumerate(ranked, start=1):
        name = item["feature"]
        rows.append((run_id, name, feature_group(name), item["importance"], rank))
    if rows:
        execute_values(
            cur,
            """
            INSERT INTO feature_importances
                (run_id, feature_name, feature_group, importance, rank)
            VALUES %s
            ON CONFLICT (run_id, feature_name) DO UPDATE SET
                feature_group = EXCLUDED.feature_group,
                importance = EXCLUDED.importance,
                rank = EXCLUDED.rank
            """,
            rows,
        )


def store_severity_contours(cur, run_id, features, valid, model, grid):
    if model is None or features is None or valid is None or grid is None:
        return 0

    flat = features[valid]
    predicted = np.zeros(valid.shape, dtype="int16")
    valid_rows, valid_cols = np.nonzero(valid)
    for start in range(0, len(flat), 200_000):
        end = start + 200_000
        predicted[valid_rows[start:end], valid_cols[start:end]] = model.predict(
            flat[start:end]
        ).astype("int16")

    mask = valid & (predicted >= 1) & (predicted <= 4)
    batch = []
    inserted = 0
    for geometry, value in shapes(
        predicted, mask=mask, transform=grid.transform, connectivity=8
    ):
        severity_class = int(value)
        if severity_class not in range(1, 5):
            continue
        if grid.crs.to_string() != "EPSG:4326":
            geometry = transform_geom(grid.crs, "EPSG:4326", geometry)
        encoded = json.dumps(geometry)
        batch.append(
            (
                run_id, severity_class, SEVERITY_LABELS[severity_class],
                encoded, encoded,
            )
        )
        if len(batch) >= 250:
            execute_values(
                cur,
                """
                INSERT INTO severity_contours
                    (run_id, severity_class, severity_label, area_ha, geom)
                VALUES %s
                """,
                batch,
                template=(
                    "(%s, %s, %s, "
                    "ST_Area(ST_SetSRID(ST_GeomFromGeoJSON(%s), 4326)::geography) / 10000.0, "
                    "ST_SetSRID(ST_GeomFromGeoJSON(%s), 4326))"
                ),
            )
            inserted += len(batch)
            batch.clear()
    if batch:
        execute_values(
            cur,
            """
            INSERT INTO severity_contours
                (run_id, severity_class, severity_label, area_ha, geom)
            VALUES %s
            """,
            batch,
            template=(
                "(%s, %s, %s, "
                "ST_Area(ST_SetSRID(ST_GeomFromGeoJSON(%s), 4326)::geography) / 10000.0, "
                "ST_SetSRID(ST_GeomFromGeoJSON(%s), 4326))"
            ),
        )
        inserted += len(batch)
    print(f"Stored {inserted} severity contour(s) for model run {run_id}")
    return inserted


def export_geojson(cur, output_path: Path):
    """Keep the old GeoJSON file in sync so the existing backend keeps working."""
    cur.execute(
        "SELECT id, ST_AsGeoJSON(geom)::json, properties FROM burn_zones ORDER BY id"
    )
    features = [
        {
            "type": "Feature",
            "properties": {"id": zone_id, **(properties or {})},
            "geometry": geometry,
        }
        for zone_id, geometry, properties in cur.fetchall()
    ]
    collection = {"type": "FeatureCollection", "features": features}
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(
        json.dumps(collection, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )


# --------------------------------------------------------------------------- #
# Entry point
# --------------------------------------------------------------------------- #
def parse_int_list(value):
    return tuple(int(v) for v in value.split(",") if v.strip())


def parse_float_list(value):
    return [float(v) for v in value.split(",") if v.strip()]


def build_parser(project_root: Path):
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument(
        "--gee-dir",
        type=Path,
        help="GEE download folder (pre_*/post_*, s1_*, dem.tif, climate.tif, manifest.json)",
    )
    parser.add_argument(
        "--burn-events",
        type=Path,
        help="Optional GEE burn events file (kebakaran_poligon.geojson or kebakaran_terdeteksi.csv)",
    )
    parser.add_argument(
        "--burned-area-file",
        type=Path,
        help="GEE burned-area GeoJSON to import into burned_area_ref (auto-detected in --gee-dir)",
    )
    parser.add_argument(
        "--hotspots-file",
        type=Path,
        help="GEE hotspots GeoJSON/CSV to import into hotspots (auto-detected in --gee-dir)",
    )
    parser.add_argument("--pre-dir", type=Path, default=Path("ml_pipeline/data/pre"))
    parser.add_argument("--post-dir", type=Path, default=Path("ml_pipeline/data/post"))
    parser.add_argument("--s1-pre-dir", type=Path, help="Sentinel-1 VV/VH before the fire")
    parser.add_argument("--s1-post-dir", type=Path, help="Sentinel-1 VV/VH after the fire")
    parser.add_argument("--dem", type=Path, help="DEM GeoTIFF (elevation + slope features)")
    parser.add_argument("--climate", type=Path, help="Climate GeoTIFF (e.g. climate.tif or rain_post.tif)")
    parser.add_argument(
        "--no-db",
        action="store_true",
        help="Run without PostGIS; classify --zones GeoJSON directly and write --output-zones",
    )
    parser.add_argument(
        "--manifest",
        type=Path,
        help="manifest.json (auto-detected in --gee-dir; used for provenance and fire dates)",
    )
    parser.add_argument(
        "--database-url",
        default=os.environ.get("DATABASE_URL"),
        help="PostGIS connection string (default: $DATABASE_URL)",
    )
    parser.add_argument("--field-plots-table", default="field_plots")
    parser.add_argument("--peat-table", default="peat_areas")
    parser.add_argument(
        "--peat-depth-column",
        default=None,
        help="Depth column of the peat table; omit when the data only gives peat extent "
        "(open sources such as the Global Peatland Map are extent only)",
    )
    parser.add_argument("--burned-ref-table", default="burned_area_ref")
    parser.add_argument("--hotspots-table", default="hotspots")
    parser.add_argument("--fire-start", help="Hotspot window start, YYYY-MM-DD")
    parser.add_argument("--fire-end", help="Hotspot window end, YYYY-MM-DD")
    parser.add_argument("--hotspot-radius-m", type=float, default=375.0)
    parser.add_argument(
        "--cbi-breaks",
        type=parse_float_list,
        default=[0.1, 1.0, 1.75, 2.5],
        help="CBI class breaks used only when field_plots has cbi but no severity_class "
        "(assumption: calibrate to your protocol)",
    )
    parser.add_argument("--min-field-plots", type=int, default=30)
    parser.add_argument("--block-size-m", type=float, default=500.0)
    parser.add_argument("--max-train-pixels", type=int, default=100_000)
    parser.add_argument("--reflectance-scale", type=float, default=10000.0)
    parser.add_argument(
        "--reflectance-offset",
        type=float,
        default=0.0,
        help="Use -1000 for raw L2A baseline >= 04.00 products (skipped for harmonised data)",
    )
    parser.add_argument(
        "--scl-mask",
        type=parse_int_list,
        default=DEFAULT_SCL_MASK,
        help="Comma-separated SCL classes to mask (default: 0,1,3,6,8,9,10,11)",
    )
    parser.add_argument(
        "--zones",
        type=Path,
        default=project_root / "backend/data/tumbang-nusa-zones.geojson",
        help="GeoJSON used only to seed burn_zones when the table is empty",
    )
    parser.add_argument(
        "--output-zones",
        type=Path,
        default=project_root / "backend/data/tumbang-nusa-zones.geojson",
        help="GeoJSON export of burn_zones after classification",
    )
    parser.add_argument(
        "--terrain-output-dir",
        type=Path,
        default=project_root / "backend/data/terrain",
        help="Directory for per-zone elevation heatmap grids and manifest",
    )
    parser.add_argument(
        "--metadata-output",
        type=Path,
        default=project_root / "backend/data/model_metadata.json",
    )
    return parser


def main():
    project_root = Path(__file__).resolve().parents[1]
    parser = build_parser(project_root)
    args = parser.parse_args()
    if not args.no_db and not args.database_url:
        parser.error("--database-url or the DATABASE_URL environment variable is required (or pass --no-db)")
    if len(args.cbi_breaks) != len(SEVERITY_LABELS) - 1:
        parser.error("--cbi-breaks needs exactly 4 comma-separated values")
    args.scl_mask = list(args.scl_mask)

    issues = []
    args.manifest = resolve_manifest_path(args)
    manifest = load_manifest(args.manifest)
    if manifest:
        args.fire_start = args.fire_start or manifest.get("fire_start")
        args.fire_end = args.fire_end or manifest.get("fire_end")
    burn_events_path = resolve_burn_events_path(args)
    burned_area_path = gee_file(args, "burned_area_file", ["kebakaran_poligon.geojson"])
    hotspots_path = gee_file(args, "hotspots_file", ["hotspots.geojson", "hotspots.csv"])

    if args.no_db:
        model = features = valid = grid = None
        names = []
        try:
            model, features, valid, grid, names, metadata = run_pipeline(args, None, issues)
        except Exception as error:  # noqa: BLE001
            note(issues, f"No model was trained ({error}); zones use the dNBR threshold fallback.")
            metadata = untrained_metadata(str(error), issues)
        classify_zones_offline(args.zones, args.output_zones, features, valid, model, grid, names)
    else:
        connection = connect(args.database_url)
        try:
            with connection, connection.cursor() as cur:  # one transaction, commits on success
                cur.execute(SCHEMA_SQL)
                seed_zones_if_empty(cur, args.zones)
                if burn_events_path is not None:
                    soft_call(
                        cur,
                        issues,
                        "Burn events import",
                        lambda: import_gee_burn_events(cur, burn_events_path, issues),
                    )
                if burned_area_path is not None:
                    soft_call(
                        cur,
                        issues,
                        "Burned-area reference import",
                        lambda: import_burned_area_ref(cur, burned_area_path),
                    )
                if hotspots_path is not None:
                    soft_call(
                        cur,
                        issues,
                        "Hotspots import",
                        lambda: import_hotspots(cur, hotspots_path),
                    )

                model = features = valid = grid = None
                names = []
                cur.execute("SAVEPOINT pipeline")
                try:
                    model, features, valid, grid, names, metadata = run_pipeline(args, cur, issues)
                    cur.execute("RELEASE SAVEPOINT pipeline")
                except Exception as error:  # noqa: BLE001 - always record a run, even a failed one
                    cur.execute("ROLLBACK TO SAVEPOINT pipeline")
                    model = features = valid = grid = None
                    names = []
                    note(issues, f"No model was trained ({error}); zones use the dNBR threshold fallback.")
                    metadata = untrained_metadata(str(error), issues)

                run_id = save_model_run(cur, metadata)
                classify_zones(cur, run_id, features, valid, model, grid, names)
                store_feature_importances(cur, run_id, metadata)
                store_severity_contours(cur, run_id, features, valid, model, grid)
                export_geojson(cur, args.output_zones)
        finally:
            connection.close()

    heatmap_count = export_elevation_heatmaps(
        args.output_zones, features, grid, names, args.terrain_output_dir
    )
    print(f"Elevation heatmaps: {heatmap_count} zone(s) -> {args.terrain_output_dir}")

    args.metadata_output.parent.mkdir(parents=True, exist_ok=True)
    args.metadata_output.write_text(
        json.dumps(metadata, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )

    accuracy = metadata["accuracy_percent"]
    print(f"Status: {metadata['status']} (labels: {metadata['label_source']})")
    print(f"Accuracy: {accuracy:.2f}%" if accuracy is not None else "Accuracy: n/a (model not trained)")
    print(f"Validation: {metadata['validation']}")
    if metadata.get("metric_note"):
        print(f"Note: {metadata['metric_note']}")
    print(f"Backend zone data: {args.output_zones}")
    print(f"Backend model metadata: {args.metadata_output}")


if __name__ == "__main__":
    main()