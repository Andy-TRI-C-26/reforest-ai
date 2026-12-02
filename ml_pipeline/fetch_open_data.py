"""Download open data for the burn-severity pipeline (input of train_rf.py).

Sources (all free to use; only the access method differs):
  Sentinel-2 L2A   Earth Search STAC, public COGs on AWS          no account
  Copernicus DEM   GLO-30 Public, public AWS bucket               no account
  NASA FIRMS       active-fire hotspots -> PostGIS `hotspots`      free MAP_KEY (email) or a manually downloaded CSV
  Sentinel-1 RTC   Microsoft Planetary Computer (optional)         free account / subscription key required

Output layout (default --out-dir ml_pipeline/data), read directly by train_rf.py:
  pre/<date>_<scene>/B04.tif B08.tif B12.tif B05 B06 B07 B8A B11 SCL.tif   (reflectance 0-1, 10 m grid)
  post/<date>_<scene>/...
  s1_pre/<date>_<scene>/VV.tif VH.tif     (only with --with-s1, linear gamma0)
  s1_post/...
  dem.tif                                  (Copernicus DEM, same grid)
  manifest.json                            (what was downloaded, sources and licence notes)

Usage:
    python ml_pipeline/fetch_open_data.py --pre-start 2026-06-01 --pre-end 2026-07-15 --post-start 2026-10-01 --post-end 2026-11-15 --dry-run
"""

import argparse
import csv
import io
import json
import math
import os
import time
import urllib.error
import urllib.request
from collections import Counter
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import NamedTuple

import numpy as np

try:
    import rasterio
    from rasterio.crs import CRS
    from rasterio.transform import from_origin
    from rasterio.warp import Resampling, reproject, transform_bounds
    HAS_RASTERIO = True
except ImportError:
    HAS_RASTERIO = False

EARTH_SEARCH = "https://earth-search.aws.element84.com/v1"
PLANETARY_COMPUTER = "https://planetarycomputer.microsoft.com/api/stac/v1"
DEM_URL = "https://copernicus-dem-30m.s3.amazonaws.com/{name}/{name}.tif"
FIRMS_URL = "https://firms.modaps.eosdis.nasa.gov/api/area/csv/{key}/{source}/{bbox}/{days}/{day}"
FIRMS_MAX_DAYS = 5  # the API documents 5 (some pages say 10); 5 is safe for both

# trainer band name -> Earth Search v1 asset key
S2_ASSETS = {
    "B04": "red",
    "B08": "nir",
    "B12": "swir22",
    "B05": "rededge1",
    "B06": "rededge2",
    "B07": "rededge3",
    "B8A": "nir08",
    "B11": "swir16",
}
S2_REQUIRED = ("B04", "B08", "B12")

HOTSPOTS_SQL = """
CREATE EXTENSION IF NOT EXISTS postgis;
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


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #
def note(issues, message):
    print(f"Notice: {message}")
    issues.append(message)


def parse_date(value):
    return datetime.strptime(value, "%Y-%m-%d").date()


def redact(message, secret):
    return message.replace(secret, "***") if secret else message


def http_get(url, secret=None, retries=3, timeout=60):
    last_error = None
    for attempt in range(retries):
        try:
            with urllib.request.urlopen(url, timeout=timeout) as response:
                return response.read().decode("utf-8", errors="replace")
        except (urllib.error.URLError, TimeoutError) as error:
            last_error = error
            time.sleep(2 ** attempt)
    raise RuntimeError(f"Request failed: {redact(str(last_error), secret)}")


def item_date(item):
    if item.datetime is not None:
        return item.datetime.strftime("%Y%m%d")
    return str(item.properties.get("datetime", "unknown"))[:10].replace("-", "")


def describe_scene(item):
    cloud = item.properties.get("eo:cloud_cover")
    cloud_text = f"{cloud:.0f}%" if isinstance(cloud, (int, float)) else "?"
    return f"{item_date(item)} cloud {cloud_text}"


def item_epsg(item):
    props = item.properties
    if props.get("proj:epsg"):
        return int(props["proj:epsg"])
    code = props.get("proj:code")  # newer STAC projection extension, e.g. "EPSG:32749"
    if code and str(code).upper().startswith("EPSG:"):
        return int(str(code).split(":")[1])
    return None


# --------------------------------------------------------------------------- #
# Grid and raster IO
# --------------------------------------------------------------------------- #
def make_grid(bbox, epsg, resolution, buffer_m, max_pixels):
    crs = CRS.from_epsg(epsg)
    west, south, east, north = transform_bounds("EPSG:4326", crs, *bbox)
    west, south, east, north = west - buffer_m, south - buffer_m, east + buffer_m, north + buffer_m
    xmin = math.floor(west / resolution) * resolution
    ymax = math.ceil(north / resolution) * resolution
    width = int(math.ceil((east - xmin) / resolution))
    height = int(math.ceil((ymax - south) / resolution))
    if width * height > max_pixels:
        raise ValueError(
            f"Grid of {width}x{height} pixels exceeds --max-pixels ({max_pixels}); "
            "use a smaller --bbox, a coarser --resolution, or raise --max-pixels"
        )
    return Grid((height, width), from_origin(xmin, ymax, resolution, resolution), crs)


def read_float(href, grid, resampling):
    """Read band 1 onto the grid as float32 (NaN = no data)."""
    with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", GDAL_HTTP_MAX_RETRY="3", GDAL_HTTP_RETRY_DELAY="1"):
        with rasterio.open(href) as source:
            out = np.full(grid.shape, np.nan, dtype="float32")
            reproject(
                source=rasterio.band(source, 1),
                destination=out,
                dst_transform=grid.transform,
                dst_crs=grid.crs,
                resampling=resampling,
                src_nodata=source.nodata,
                dst_nodata=np.nan,
            )
    return out


def read_scl(href, grid):
    """Scene classification layer as uint8, nearest neighbour (0 = no data)."""
    with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", GDAL_HTTP_MAX_RETRY="3", GDAL_HTTP_RETRY_DELAY="1"):
        with rasterio.open(href) as source:
            out = np.zeros(grid.shape, dtype="uint8")
            reproject(
                source=rasterio.band(source, 1),
                destination=out,
                dst_transform=grid.transform,
                dst_crs=grid.crs,
                resampling=Resampling.nearest,
                src_nodata=0,
                dst_nodata=0,
            )
    return out


def write_tif(path: Path, array, grid: Grid, nodata):
    path.parent.mkdir(parents=True, exist_ok=True)
    with rasterio.open(
        path, "w", driver="GTiff", height=grid.shape[0], width=grid.shape[1], count=1,
        dtype=array.dtype, crs=grid.crs, transform=grid.transform, nodata=nodata,
        compress="deflate", tiled=True,
    ) as destination:
        destination.write(array, 1)


# --------------------------------------------------------------------------- #
# Sentinel-2 (Earth Search)
# --------------------------------------------------------------------------- #
def search_s2(client, bbox, start, end, max_cloud, max_scenes):
    search = client.search(
        collections=["sentinel-2-l2a"],
        bbox=list(bbox),
        datetime=f"{start.isoformat()}/{end.isoformat()}",
        query={"eo:cloud_cover": {"lt": max_cloud}},
        max_items=300,
    )
    items = sorted(search.items(), key=lambda i: i.properties.get("eo:cloud_cover", 100.0))
    return items[:max_scenes]


def export_s2_scene(item, grid, scene_dir: Path, issues):
    """Write reflectance bands (0-1) and SCL for one scene. Returns False if unusable."""
    arrays = {}
    for band, key in S2_ASSETS.items():
        asset = item.assets.get(key)
        if asset is None:
            if band in S2_REQUIRED:
                note(issues, f"{item.id}: missing asset '{key}', scene skipped")
                return False
            continue
        raster_bands = asset.extra_fields.get("raster:bands") or [{}]
        scale = raster_bands[0].get("scale", 0.0001)
        offset = raster_bands[0].get("offset", 0.0)  # -0.1 for processing baseline >= 04.00
        counts = read_float(asset.href, grid, Resampling.bilinear)
        arrays[band] = (counts * scale + offset).astype("float32")

    scl_asset = item.assets.get("scl")
    scl = read_scl(scl_asset.href, grid) if scl_asset is not None else None
    if scl is None:
        note(issues, f"{item.id}: no SCL asset, clouds cannot be masked for this scene")

    coverage = np.isfinite(arrays["B08"])
    if scl is not None:
        coverage &= scl != 0
    if coverage.mean() < 0.05:
        note(issues, f"{item.id}: less than 5% of the area covered, scene skipped")
        return False

    for band, values in arrays.items():
        write_tif(scene_dir / f"{band}.tif", values, grid, np.nan)
    if scl is not None:
        write_tif(scene_dir / "SCL.tif", scl, grid, 0)
    return True


def fetch_s2(args, bbox, issues):
    from pystac_client import Client

    client = Client.open(EARTH_SEARCH)
    windows = {
        "pre": (args.pre_start, args.pre_end),
        "post": (args.post_start, args.post_end),
    }
    found = {}
    for name, (start, end) in windows.items():
        found[name] = search_s2(client, bbox, start, end, args.max_cloud, args.max_scenes)
        listing = ", ".join(describe_scene(i) for i in found[name]) or "none"
        print(f"Sentinel-2 {name}: {len(found[name])} scenes ({listing})")
        if not found[name]:
            raise RuntimeError(
                f"No Sentinel-2 scenes in the {name} window; widen the dates or raise --max-cloud"
            )

    epsg = item_epsg(found["pre"][0])
    if epsg is None:
        raise RuntimeError("Could not read the UTM EPSG code from the Sentinel-2 item")
    grid = make_grid(bbox, epsg, args.resolution, args.buffer_m, args.max_pixels)
    print(f"Grid: EPSG:{epsg}, {grid.shape[1]}x{grid.shape[0]} px at {args.resolution:g} m")

    section = {
        "name": "Sentinel-2 L2A",
        "provider": "Copernicus / ESA via Earth Search (Element 84) public COGs on AWS",
        "access": "no account",
        "license_note": "Copernicus Sentinel data (free, full and open); cite as modified Copernicus Sentinel data",
        "scenes": {},
    }
    if args.dry_run:
        for name, items in found.items():
            section["scenes"][name] = [i.id for i in items]
        return grid, section

    for name, items in found.items():
        kept = []
        for item in items:
            scene_dir = args.out_dir / name / f"{item_date(item)}_{item.id}"
            print(f"  {name}: {item.id}")
            if export_s2_scene(item, grid, scene_dir, issues):
                kept.append(item.id)
        if not kept:
            raise RuntimeError(f"No usable Sentinel-2 scene exported for the {name} window")
        section["scenes"][name] = kept
    return grid, section


# --------------------------------------------------------------------------- #
# Copernicus DEM GLO-30
# --------------------------------------------------------------------------- #
def dem_tile_names(bbox):
    west, south, east, north = bbox
    names = []
    for lat in range(math.floor(south), math.floor(north) + 1):
        for lon in range(math.floor(west), math.floor(east) + 1):
            ns = "N" if lat >= 0 else "S"
            ew = "E" if lon >= 0 else "W"
            names.append(f"Copernicus_DSM_COG_10_{ns}{abs(lat):02d}_00_{ew}{abs(lon):03d}_00_DEM")
    return names


def fetch_dem(args, bbox, grid, issues):
    names = dem_tile_names(bbox)
    section = {
        "name": "Copernicus DEM GLO-30 (DSM)",
        "provider": "Copernicus / ESA, public AWS Open Data bucket copernicus-dem-30m",
        "access": "no account",
        "license_note": "GLO-30 Public is free for the general public under the Copernicus licence; attribution required. It is a surface model (includes canopy)",
        "tiles": names,
    }
    if args.dry_run:
        return section

    mosaic = np.full(grid.shape, np.nan, dtype="float32")
    loaded = 0
    for name in names:
        url = DEM_URL.format(name=name)
        try:
            tile = read_float(url, grid, Resampling.bilinear)
        except Exception as error:  # noqa: BLE001 - ocean/unreleased tiles simply do not exist
            note(issues, f"DEM tile {name} unavailable: {error}")
            continue
        mosaic = np.where(np.isnan(mosaic), tile, mosaic)
        loaded += 1
    if loaded == 0:
        raise RuntimeError("No DEM tile could be read")
    write_tif(args.out_dir / "dem.tif", mosaic.astype("float32"), grid, np.nan)
    section["tiles_loaded"] = loaded
    return section


# --------------------------------------------------------------------------- #
# Sentinel-1 RTC (optional, Planetary Computer account required)
# --------------------------------------------------------------------------- #
def choose_orbit(pre_items, post_items):
    """Pick the (orbit_state, relative_orbit) present in both periods with most scenes."""
    def key(item):
        return (item.properties.get("sat:orbit_state"), item.properties.get("sat:relative_orbit"))

    pre_counts = Counter(key(i) for i in pre_items)
    post_counts = Counter(key(i) for i in post_items)
    common = set(pre_counts) & set(post_counts)
    if not common:
        return None
    return max(common, key=lambda k: (min(pre_counts[k], post_counts[k]), str(k)))


def fetch_s1(args, bbox, grid, issues):
    import planetary_computer
    from pystac_client import Client

    catalog = Client.open(PLANETARY_COMPUTER, modifier=planetary_computer.sign_inplace)

    def find(start, end):
        search = catalog.search(
            collections=["sentinel-1-rtc"],
            bbox=list(bbox),
            datetime=f"{start.isoformat()}/{end.isoformat()}",
            max_items=300,
        )
        return [i for i in search.items() if "vv" in i.assets and "vh" in i.assets]

    pre_items = find(args.pre_start, args.pre_end)
    post_items = find(args.post_start, args.post_end)
    orbit = choose_orbit(pre_items, post_items)
    section = {
        "name": "Sentinel-1 RTC",
        "provider": "Copernicus / ESA, terrain-corrected by Microsoft Planetary Computer",
        "access": "free Planetary Computer account / subscription key required",
        "license_note": "Copernicus Sentinel data (free, full and open)",
        "scenes": {},
    }
    if orbit is None:
        note(issues, "Sentinel-1: no orbit/track present in both periods, S1 skipped")
        return None

    def same_orbit(item):
        return (item.properties.get("sat:orbit_state"), item.properties.get("sat:relative_orbit")) == orbit

    selected = {
        "s1_pre": [i for i in pre_items if same_orbit(i)][: args.max_scenes],
        "s1_post": [i for i in post_items if same_orbit(i)][: args.max_scenes],
    }
    print(f"Sentinel-1 orbit {orbit}: {len(selected['s1_pre'])} pre / {len(selected['s1_post'])} post scenes")
    for name, items in selected.items():
        section["scenes"][name] = [i.id for i in items]
        if args.dry_run:
            continue
        for item in items:
            scene_dir = args.out_dir / name / f"{item_date(item)}_{item.id}"
            for pol in ("vv", "vh"):
                values = read_float(item.assets[pol].href, grid, Resampling.bilinear)
                write_tif(scene_dir / f"{pol.upper()}.tif", values, grid, np.nan)
    return section


# --------------------------------------------------------------------------- #
# NASA FIRMS hotspots -> PostGIS
# --------------------------------------------------------------------------- #
def firms_requests(start: date, end: date):
    """Split [start, end] into (day, span) chunks no longer than FIRMS_MAX_DAYS."""
    chunks = []
    day = start
    while day <= end:
        span = min(FIRMS_MAX_DAYS, (end - day).days + 1)
        chunks.append((day, span))
        day += timedelta(days=span)
    return chunks


def fetch_firms_rows(map_key, source, bbox, start, end):
    rows = []
    area = ",".join(f"{v:.5f}" for v in bbox)
    for day, span in firms_requests(start, end):
        url = FIRMS_URL.format(key=map_key, source=source, bbox=area, days=span, day=day.isoformat())
        text = http_get(url, secret=map_key)
        header = text.splitlines()[0] if text.strip() else ""
        if "latitude" not in header:
            raise RuntimeError(f"Unexpected FIRMS response: {redact(text[:100], map_key)!r}")
        rows.extend(csv.DictReader(io.StringIO(text)))
    return rows


def read_hotspot_csv(path: Path):
    with open(path, newline="", encoding="utf-8") as handle:
        return list(csv.DictReader(handle))


def to_float(value):
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def hotspot_tuples(rows, source, bbox):
    west, south, east, north = bbox
    out = []
    for row in rows:
        lat, lon = to_float(row.get("latitude")), to_float(row.get("longitude"))
        if lat is None or lon is None or not (south <= lat <= north and west <= lon <= east):
            continue
        acq_date = row.get("acq_date")
        if not acq_date:
            continue
        out.append((
            lon, lat, lat, lon, acq_date, (row.get("acq_time") or "").strip(),
            row.get("satellite"), row.get("instrument"), row.get("confidence"),
            to_float(row.get("frp")), row.get("daynight"), source,
        ))
    return out


def save_hotspots(database_url, tuples, table_note):
    import psycopg2
    from psycopg2.extras import execute_values

    connection = psycopg2.connect(database_url)
    try:
        with connection, connection.cursor() as cur:
            cur.execute(HOTSPOTS_SQL)
            if tuples:
                execute_values(
                    cur,
                    "INSERT INTO hotspots (geom, latitude, longitude, acq_date, acq_time, satellite, "
                    "instrument, confidence, frp, daynight, source) VALUES %s "
                    "ON CONFLICT (source, acq_date, acq_time, latitude, longitude) DO NOTHING",
                    tuples,
                    template="(ST_SetSRID(ST_MakePoint(%s, %s), 4326), %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
                )
    finally:
        connection.close()
    print(f"Hotspots: {len(tuples)} rows offered to PostGIS table 'hotspots' ({table_note})")


def aoi_from_db(database_url):
    import psycopg2

    connection = psycopg2.connect(database_url)
    try:
        with connection.cursor() as cur:
            cur.execute(
                "SELECT ST_XMin(e), ST_YMin(e), ST_XMax(e), ST_YMax(e) "
                "FROM (SELECT ST_Extent(geom) AS e FROM burn_zones) t"
            )
            row = cur.fetchone()
    finally:
        connection.close()
    if not row or row[0] is None:
        raise ValueError("burn_zones is empty; pass --bbox west south east north instead")
    return tuple(float(v) for v in row)


def fetch_hotspots(args, bbox, issues):
    start = args.fire_start or args.pre_end
    end = args.fire_end or args.post_start
    section = {
        "name": "NASA FIRMS active fire hotspots",
        "provider": "NASA LANCE/FIRMS",
        "access": "free MAP_KEY (email registration) or manual CSV download",
        "license_note": "NASA open data; acknowledge NASA FIRMS",
        "window": [start.isoformat(), end.isoformat()],
    }
    if not args.database_url:
        note(issues, "Hotspots need --database-url (they are stored in PostGIS): skipped")
        return None

    if args.hotspots_csv:
        rows = read_hotspot_csv(args.hotspots_csv)
        source, origin = "FIRMS-manual-csv", f"file {args.hotspots_csv.name}"
    else:
        map_key = args.firms_map_key or os.environ.get("FIRMS_MAP_KEY")
        if not map_key:
            note(issues, "No FIRMS MAP_KEY (--firms-map-key / $FIRMS_MAP_KEY) and no --hotspots-csv: hotspots skipped")
            return None
        if args.dry_run:
            print(f"Hotspots: {len(firms_requests(start, end))} FIRMS requests would be made ({args.firms_source})")
            return section
        rows = fetch_firms_rows(map_key, args.firms_source, bbox, start, end)
        source, origin = args.firms_source, "FIRMS area API"

    tuples = hotspot_tuples(rows, source, bbox)
    if args.dry_run:
        print(f"Hotspots: {len(tuples)} rows inside the area would be stored")
        return section
    save_hotspots(args.database_url, tuples, origin)
    section["rows"] = len(tuples)
    section["source_id"] = source
    return section


# --------------------------------------------------------------------------- #
# Entry point
# --------------------------------------------------------------------------- #
def build_parser():
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("--pre-start", type=parse_date, required=True)
    parser.add_argument("--pre-end", type=parse_date, required=True)
    parser.add_argument("--post-start", type=parse_date, required=True)
    parser.add_argument("--post-end", type=parse_date, required=True)
    parser.add_argument("--bbox", type=float, nargs=4, metavar=("W", "S", "E", "N"),
                        help="Area in WGS84; default: extent of burn_zones in PostGIS")
    parser.add_argument("--database-url", default=os.environ.get("DATABASE_URL"))
    parser.add_argument("--out-dir", type=Path, default=Path("ml_pipeline/data"))
    parser.add_argument("--resolution", type=float, default=10.0)
    parser.add_argument("--buffer-m", type=float, default=500.0)
    parser.add_argument("--max-cloud", type=float, default=70.0,
                        help="Scene-level cloud cover limit (%%); pixels are masked later with SCL")
    parser.add_argument("--max-scenes", type=int, default=6, help="Scenes per period (clearest first)")
    parser.add_argument("--max-pixels", type=int, default=60_000_000)
    parser.add_argument("--skip-dem", action="store_true")
    parser.add_argument("--with-s1", action="store_true",
                        help="Also fetch Sentinel-1 RTC (needs a free Planetary Computer account/key)")
    parser.add_argument("--firms-map-key", help="Free NASA FIRMS MAP_KEY (default: $FIRMS_MAP_KEY)")
    parser.add_argument("--firms-source", default="VIIRS_SNPP_SP",
                        help="FIRMS source, e.g. VIIRS_SNPP_SP, VIIRS_NOAA20_SP, VIIRS_SNPP_NRT")
    parser.add_argument("--hotspots-csv", type=Path, help="FIRMS CSV downloaded manually (no key needed)")
    parser.add_argument("--fire-start", type=parse_date, help="Hotspot window start (default: --pre-end)")
    parser.add_argument("--fire-end", type=parse_date, help="Hotspot window end (default: --post-start)")
    parser.add_argument("--skip-hotspots", action="store_true")
    parser.add_argument("--dry-run", action="store_true", help="Search and report only; download nothing")
    return parser


def main():
    args = build_parser().parse_args()
    if not HAS_RASTERIO:
        raise SystemExit("rasterio is required (pip install rasterio pystac-client)")
    if args.pre_end >= args.post_start:
        raise SystemExit("--pre-end must be before --post-start")

    issues = []
    if args.bbox:
        bbox = tuple(args.bbox)
    elif args.database_url:
        bbox = aoi_from_db(args.database_url)
    else:
        raise SystemExit("Give --bbox or --database-url (area is taken from burn_zones)")
    pad = args.buffer_m / 111_320.0
    bbox = (bbox[0] - pad, bbox[1] - pad, bbox[2] + pad, bbox[3] + pad)
    print(f"Area (WGS84): {', '.join(f'{v:.4f}' for v in bbox)}")

    sources = []
    grid, s2_section = fetch_s2(args, bbox, issues)
    sources.append(s2_section)

    if not args.skip_dem:
        try:
            sources.append(fetch_dem(args, bbox, grid, issues))
        except Exception as error:  # noqa: BLE001 - DEM is optional
            note(issues, f"DEM skipped: {error}")

    if args.with_s1:
        try:
            s1_section = fetch_s1(args, bbox, grid, issues)
            if s1_section:
                sources.append(s1_section)
        except Exception as error:  # noqa: BLE001 - S1 is optional
            note(issues, f"Sentinel-1 skipped: {error}")

    if not args.skip_hotspots:
        try:
            hotspot_section = fetch_hotspots(args, bbox, issues)
            if hotspot_section:
                sources.append(hotspot_section)
        except Exception as error:  # noqa: BLE001 - hotspots are optional
            note(issues, f"Hotspots skipped: {redact(str(error), args.firms_map_key or os.environ.get('FIRMS_MAP_KEY'))}")

    manifest = {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "dry_run": args.dry_run,
        "bbox_wgs84": list(bbox),
        "grid": {"epsg": grid.crs.to_epsg(), "resolution_m": args.resolution, "shape": list(grid.shape)},
        "periods": {
            "pre": [args.pre_start.isoformat(), args.pre_end.isoformat()],
            "post": [args.post_start.isoformat(), args.post_end.isoformat()],
        },
        "sources": sources,
        "notes": issues,
    }
    if not args.dry_run:
        args.out_dir.mkdir(parents=True, exist_ok=True)
        (args.out_dir / "manifest.json").write_text(
            json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
        )
        print(f"Manifest: {args.out_dir / 'manifest.json'}")
        extra = f" --s1-pre-dir {args.out_dir}/s1_pre --s1-post-dir {args.out_dir}/s1_post" if args.with_s1 else ""
        dem = f" --dem {args.out_dir}/dem.tif" if not args.skip_dem else ""
        print(f"Next: python ml_pipeline/train_rf.py --pre-dir {args.out_dir}/pre --post-dir {args.out_dir}/post{dem}{extra} --fire-start {(args.fire_start or args.pre_end)} --fire-end {(args.fire_end or args.post_start)}")
    else:
        print("Dry run complete: nothing was downloaded.")


if __name__ == "__main__":
    main()
