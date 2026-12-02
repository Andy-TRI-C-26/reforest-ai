"""Train the burn-severity model and store zones, predictions and model runs in PostGIS.

Inputs (everything except the Sentinel-2 core bands is optional and skipped when absent):

  Sentinel-2   --pre-dir / --post-dir: B04, B08, B12 (+ B05 B06 B07 B8A B11 and SCL).
               Put the bands directly in the directory (one scene) or in one
               sub-directory per scene (a cloud-masked median composite is built).
  Sentinel-1   --s1-pre-dir / --s1-post-dir: VV.tif and VH.tif (same scene rules).
  Terrain      --dem: DEM GeoTIFF (elevation + slope).
  PostGIS      field_plots, peat_areas, burned_area_ref and hotspots tables.

Open data: fetch_open_data.py downloads Sentinel-2, Copernicus DEM, FIRMS hotspots (and
optionally Sentinel-1) in exactly this layout and writes manifest.json. The manifest is
copied into the model run metadata (data_sources) so every run records where its data came
from. Field plots are the one input no open source can replace.

Labels: when the field_plots table has enough usable plots the model is trained and
validated on them (spatial block cross-validation). Otherwise it falls back to
dNBR-threshold proxy labels, and the reported accuracy is only agreement with dNBR.

Usage:
    DATABASE_URL=postgresql://user:pass@db:5432/dbname python ml_pipeline/train_rf.py --pre-dir data/pre --post-dir data/post
"""

import argparse
import json
import math
import os
import time
import warnings
from pathlib import Path
from typing import NamedTuple

import numpy as np

# Optional imports with graceful fallbacks
try:
    import rasterio
    from rasterio.features import geometry_mask, rasterize
    from rasterio.transform import array_bounds, rowcol
    from rasterio.warp import Resampling, reproject, transform_bounds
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

CREATE TABLE IF NOT EXISTS burn_zones (
    id          TEXT PRIMARY KEY,
    geom        geometry(Geometry, 4326) NOT NULL,
    properties  JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS burn_zones_geom_idx ON burn_zones USING GIST (geom);

CREATE TABLE IF NOT EXISTS model_runs (
    id          SERIAL PRIMARY KEY,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    status      TEXT NOT NULL,
    metadata    JSONB NOT NULL
);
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


def find_band_file(scene: Path, band: str):
    """Find a band GeoTIFF supporting exact (B04.tif), unpadded (B4.tif), and prefixed (pre_B4.tif) names."""
    candidates = band_candidates(band)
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


def find_scenes(directory: Path, marker: str = "B04.tif"):
    """A directory is one scene if it holds the marker band, else each sub-directory is."""
    marker_band = Path(marker).stem
    if find_band_file(directory, marker_band) is not None:
        return [directory]
    scenes = sorted(
        p for p in directory.iterdir()
        if p.is_dir() and find_band_file(p, marker_band) is not None
    )
    if not scenes:
        raise FileNotFoundError(f"No scene with {marker} found in {directory}")
    return scenes


def reference_grid(directory: Path) -> Grid:
    scene = find_scenes(directory)[0]
    b08_path = find_band_file(scene, "B08")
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


def load_s2_composite(directory: Path, grid: Grid, args, issues):
    scenes = find_scenes(directory)
    per_band = {band: [] for band in S2_REQUIRED + S2_OPTIONAL}
    for scene in scenes:
        mask = None
        scl_path = find_band_file(scene, "SCL")
        if scl_path is not None:
            scl = read_to_grid(scl_path, grid, Resampling.nearest)
            mask = ~np.isfinite(scl) | np.isin(scl, args.scl_mask)
        else:
            note(issues, f"{scene} has no SCL.tif: clouds are not masked for this scene")
        for band in per_band:
            path = find_band_file(scene, band)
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


def load_climate(path: Path, grid: Grid):
    with rasterio.open(path) as source:
        count = source.count
        descriptions = list(source.descriptions or ())

    layers = {}
    for idx in range(1, count + 1):
        desc = descriptions[idx - 1] if idx - 1 < len(descriptions) else None
        name = desc.strip() if desc and desc.strip() else f"climate_band_{idx}"
        layers[name] = read_to_grid(path, grid, Resampling.bilinear, band=idx)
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


def build_dataset(args, cur, issues):
    if not HAS_RASTERIO:
        raise RuntimeError("rasterio is required to read GeoTIFF rasters")
    if not (args.pre_dir.exists() and args.post_dir.exists()):
        raise FileNotFoundError(
            f"Sentinel-2 directories not found: {args.pre_dir} / {args.post_dir}"
        )

    grid = reference_grid(args.pre_dir)
    pre, n_pre = load_s2_composite(args.pre_dir, grid, args, issues)
    post, n_post = load_s2_composite(args.post_dir, grid, args, issues)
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

    extras = {}
    dem_path = args.dem
    if dem_path is None:
        candidate = args.pre_dir.parent / "dem.tif"
        if candidate.exists():
            dem_path = candidate
    if dem_path is not None:
        terrain = soft_call(None, issues, "DEM", lambda: load_terrain(dem_path, grid))
        if terrain is not None:
            extras["elevation_m"], extras["slope_deg"] = terrain
            groups.append("terrain")

    climate_path = args.climate
    if climate_path is None:
        candidate = args.pre_dir.parent / "climate.tif"
        if candidate.exists():
            climate_path = candidate
    if climate_path is not None:
        climate = soft_call(None, issues, "Climate", lambda: load_climate(climate_path, grid))
        if climate:
            extras.update(climate)
            groups.append("climate")

    if grid.crs.to_epsg() is None:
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
    """Provenance written by fetch_open_data.py (None when absent or unreadable)."""
    if path is None or not Path(path).exists():
        return None
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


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

    manifest = load_manifest(args.manifest)
    if manifest is None:
        note(issues, "No data manifest found: data provenance is not recorded for this run")
    features, names, groups_used, grid, scenes = build_dataset(args, cur, issues)
    valid = np.isfinite(features).all(axis=-1)
    if not valid.any():
        raise ValueError("no pixel has valid values for every feature")

    field = None
    if grid.crs.to_epsg() is not None and table_exists(cur, args.field_plots_table):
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
        "feature_names": names,
        "feature_groups": groups_used,
        "n_training_samples": int(len(y)),
        "n_field_plots": n_plots,
        "scenes": scenes,
        "data_sources": manifest.get("sources") if manifest else None,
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


def predict_zone(zone_id, geometry, features, valid, model, transform, index):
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
    for start in range(0, len(pixels), 200_000):
        proba = model.predict_proba(pixels[start:start + 200_000])
        proba_sum += proba.sum(axis=0)
        vote_counts += np.bincount(proba.argmax(axis=1), minlength=n_classes)

    mean_proba = proba_sum / len(pixels)
    best = int(mean_proba.argmax())
    predicted_class = int(model.classes_[best])
    share = np.zeros(len(SEVERITY_LABELS))
    share[model.classes_.astype(int)] = vote_counts / len(pixels)
    mean = pixels.mean(axis=0)

    return {
        "nbr_pre": round(float(mean[index["NBR_pre"]]), 6),
        "nbr_post": round(float(mean[index["NBR_post"]]), 6),
        "dnbr": round(float(mean[index["dNBR"]]), 6),
        "ndvi": round(float(mean[index["NDVI_post"]]), 6),
        "severity": SEVERITY_LABELS[predicted_class],
        "predicted_severity": SEVERITY_LABELS[predicted_class],
        "model_confidence": round(float(mean_proba[best]), 4),
        "class_share": [round(float(v), 4) for v in share],
        "pixel_count": int(len(pixels)),
        "prediction_source": "random_forest",
    }


def threshold_fallback(properties):
    """Used when a zone cannot be predicted by the model (no overlap / no model)."""
    predicted_class = dnbr_to_class(float(properties.get("dnbr", 0.35)))
    return {
        "severity": SEVERITY_LABELS[predicted_class],
        "predicted_severity": SEVERITY_LABELS[predicted_class],
        "model_confidence": None,
        "prediction_source": "dnbr_threshold_fallback",
    }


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

    if can_predict:
        # PostGIS reprojects the zone polygons into the raster CRS (e.g. UTM 49S).
        cur.execute(
            "SELECT id, ST_AsGeoJSON(ST_Transform(geom, %s))::json, properties "
            "FROM burn_zones ORDER BY id",
            (epsg,),
        )
    else:
        cur.execute("SELECT id, NULL, properties FROM burn_zones ORDER BY id")
    rows = cur.fetchall()

    patches = []
    for zone_id, projected, properties in rows:
        patch = None
        if projected is not None:
            patch = predict_zone(
                zone_id, projected, features, valid, model, grid.transform, index
            )
        if patch is None:
            patch = threshold_fallback(properties or {})
        patch["model_run_id"] = run_id
        patches.append((zone_id, Json(patch)))

    if patches:
        execute_values(
            cur,
            "UPDATE burn_zones AS z "
            "SET properties = z.properties || v.patch, updated_at = now() "
            "FROM (VALUES %s) AS v(id, patch) WHERE z.id = v.id",
            patches,
            template="(%s, %s::jsonb)",
        )
    print(f"Updated {len(patches)} zones in burn_zones (model run {run_id})")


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
    parser.add_argument("--pre-dir", type=Path, default=Path("ml_pipeline/data/pre"))
    parser.add_argument("--post-dir", type=Path, default=Path("ml_pipeline/data/post"))
    parser.add_argument("--s1-pre-dir", type=Path, help="Sentinel-1 VV/VH before the fire")
    parser.add_argument("--s1-post-dir", type=Path, help="Sentinel-1 VV/VH after the fire")
    parser.add_argument("--dem", type=Path, help="DEM GeoTIFF (elevation + slope features)")
    parser.add_argument("--climate", type=Path, help="Climate GeoTIFF (e.g. temperature_2m, total_precipitation)")
    parser.add_argument(
        "--manifest",
        type=Path,
        default=Path("ml_pipeline/data/manifest.json"),
        help="manifest.json from fetch_open_data.py (recorded in the model run metadata)",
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
        "--metadata-output",
        type=Path,
        default=project_root / "backend/data/model_metadata.json",
    )
    return parser


def main():
    project_root = Path(__file__).resolve().parents[1]
    parser = build_parser(project_root)
    args = parser.parse_args()
    if not args.database_url:
        parser.error("--database-url or the DATABASE_URL environment variable is required")
    if len(args.cbi_breaks) != len(SEVERITY_LABELS) - 1:
        parser.error("--cbi-breaks needs exactly 4 comma-separated values")
    args.scl_mask = list(args.scl_mask)

    issues = []
    connection = connect(args.database_url)
    try:
        with connection, connection.cursor() as cur:  # one transaction, commits on success
            cur.execute(SCHEMA_SQL)
            seed_zones_if_empty(cur, args.zones)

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
            export_geojson(cur, args.output_zones)
    finally:
        connection.close()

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