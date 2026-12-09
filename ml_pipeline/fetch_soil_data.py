#!/usr/bin/env python3
"""Fetch soil properties and WRB soil classification from ISRIC SoilGrids v2.0
for each zone polygon in tumbang-nusa-zones.geojson, and classify peatland
soil types to strengthen species/seedling selection.
"""

from __future__ import annotations

import argparse
import json
import math
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

SOILGRIDS_PROPS_URL = "https://rest.isric.org/soilgrids/v2.0/properties/query"
SOILGRIDS_CLASS_URL = "https://rest.isric.org/soilgrids/v2.0/classification/query"

DEFAULT_INPUT = Path(__file__).resolve().parent.parent / "backend" / "data" / "tumbang-nusa-zones.geojson"


def _ring_centroid(ring: list[list[float]]) -> tuple[float, float]:
    if not ring:
        return (0.0, 0.0)
    xs = [pt[0] for pt in ring]
    ys = [pt[1] for pt in ring]
    return (sum(xs) / len(xs), sum(ys) / len(ys))


def geometry_centroid(geometry: dict[str, Any]) -> tuple[float, float]:
    gtype = geometry.get("type")
    coords = geometry.get("coordinates") or []
    if gtype == "Polygon" and coords:
        return _ring_centroid(coords[0])
    if gtype == "MultiPolygon" and coords and coords[0]:
        return _ring_centroid(coords[0][0])
    if gtype == "Point" and len(coords) >= 2:
        return (float(coords[0]), float(coords[1]))
    raise ValueError(f"Unsupported geometry type for centroid: {gtype}")


def _http_get_json(url: str, timeout: float = 12.0, retries: int = 2) -> dict[str, Any] | None:
    for attempt in range(retries + 1):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "ReforestAI/1.0"})
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError):
            if attempt < retries:
                time.sleep(0.8 * (attempt + 1))
    return None


def fetch_soilgrids_point(lon: float, lat: float) -> dict[str, Any]:
    props_params = urllib.parse.urlencode(
        [
            ("lon", f"{lon:.5f}"),
            ("lat", f"{lat:.5f}"),
            ("property", "phh2o"),
            ("property", "soc"),
            ("property", "clay"),
            ("property", "sand"),
            ("property", "bdod"),
            ("depth", "0-5cm"),
            ("value", "mean"),
        ]
    )
    props_data = _http_get_json(f"{SOILGRIDS_PROPS_URL}?{props_params}")
    class_params = urllib.parse.urlencode(
        [("lon", f"{lon:.5f}"), ("lat", f"{lat:.5f}"), ("number_classes", "1")]
    )
    class_data = _http_get_json(f"{SOILGRIDS_CLASS_URL}?{class_params}")

    extracted: dict[str, Any] = {}
    if props_data:
        layers = props_data.get("properties", {}).get("layers", [])
        raw_vals: dict[str, float] = {}
        for layer in layers:
            name = layer.get("name")
            depths = layer.get("depths") or []
            if depths:
                val = depths[0].get("values", {}).get("mean")
                if val is not None and not math.isnan(float(val)):
                    raw_vals[name] = float(val)
        if "phh2o" in raw_vals:
            extracted["soil_ph"] = round(raw_vals["phh2o"] / 10.0, 2)
        if "soc" in raw_vals:
            extracted["soil_soc_g_kg"] = round(raw_vals["soc"] / 10.0, 1)
        if "clay" in raw_vals:
            extracted["soil_clay_pct"] = round(raw_vals["clay"] / 10.0, 1)
        if "sand" in raw_vals:
            extracted["soil_sand_pct"] = round(raw_vals["sand"] / 10.0, 1)
        if "bdod" in raw_vals:
            extracted["soil_bdod_g_cm3"] = round(raw_vals["bdod"] / 100.0, 2)

    if class_data:
        wrb = class_data.get("wrb_class_name")
        if wrb:
            extracted["soil_wrb_class"] = wrb

    return extracted


def classify_peatland_soil(props: dict[str, Any], soil: dict[str, Any]) -> str:
    peat_depth = props.get("peat_depth_m")
    soc = soil.get("soil_soc_g_kg")
    clay = soil.get("soil_clay_pct")
    sand = soil.get("soil_sand_pct")
    wrb = (soil.get("soil_wrb_class") or "").lower()

    is_peat = (
        (peat_depth is not None and float(peat_depth) >= 0.5)
        or (soc is not None and float(soc) >= 120.0)
        or "histosol" in wrb
    )
    if is_peat:
        if (peat_depth is not None and float(peat_depth) >= 3.0) or (soc is not None and float(soc) >= 220.0):
            return "Gambut Dalam (Histosol Fibrik/Hemik)"
        return "Gambut Sedang-Dangkal (Histosol Saprik)"
    if (clay is not None and float(clay) >= 35.0) or any(k in wrb for k in ("gleysol", "fluvisol")):
        return "Tanah Aluvial / Gleisol Rawa"
    if (sand is not None and float(sand) >= 55.0) or "podzol" in wrb:
        return "Tanah Pasir Kuarsa / Podsol"
    return "Tanah Mineral Liat Berasam"


def enrich_geojson(input_path: Path, output_path: Path, delay_s: float = 0.25, dry_run: bool = False) -> None:
    data = json.loads(input_path.read_text(encoding="utf-8"))
    features = data.get("features", [])
    api_hits = 0

    for idx, feat in enumerate(features, start=1):
        props = feat.setdefault("properties", {})
        lon, lat = geometry_centroid(feat["geometry"])
        soil = {} if dry_run else fetch_soilgrids_point(lon, lat)
        if soil:
            api_hits += 1
            props.update(soil)
            props["soil_source"] = "ISRIC SoilGrids v2.0"
        else:
            # Deterministic fallback derived from zone hydrology/peat depth if offline
            peat = float(props.get("peat_depth_m") or 2.0)
            props.setdefault("soil_ph", round(max(3.3, 4.4 - 0.15 * peat), 2))
            props.setdefault("soil_soc_g_kg", round(180.0 + 45.0 * peat, 1))
            props.setdefault("soil_clay_pct", 28.0)
            props.setdefault("soil_sand_pct", 34.0)
            props.setdefault("soil_bdod_g_cm3", round(max(0.12, 0.35 - 0.04 * peat), 2))
            props.setdefault("soil_wrb_class", "Histosols" if peat >= 0.5 else "Gleysols")
            props["soil_source"] = "Peatland Fallback Estimate"

        props["soil_type"] = classify_peatland_soil(props, props)
        print(f"[{idx}/{len(features)}] {props.get('id')}: {props['soil_type']} (pH={props.get('soil_ph')}, SOC={props.get('soil_soc_g_kg')} g/kg)")
        if not dry_run and delay_s > 0 and idx < len(features):
            time.sleep(delay_s)

    output_path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Done: enriched {len(features)} zones ({api_hits} via SoilGrids API) -> {output_path}")
    return features


def sync_soil_to_postgis(features: list[dict[str, Any]], container: str = "reforest-postgres") -> int:
    soil_keys = (
        "soil_type",
        "soil_wrb_class",
        "soil_ph",
        "soil_soc_g_kg",
        "soil_clay_pct",
        "soil_sand_pct",
        "soil_bdod_g_cm3",
        "soil_source",
    )
    sql_lines = ["BEGIN;"]
    for feat in features:
        props = feat.get("properties") or {}
        zid = props.get("id")
        if not zid:
            continue
        soil = {k: props[k] for k in soil_keys if props.get(k) is not None}
        if not soil:
            continue
        soil_json = json.dumps(soil, ensure_ascii=False).replace("'", "''")
        zid_esc = str(zid).replace("'", "''")
        sql_lines.append(
            f"UPDATE burn_zones SET properties = COALESCE(properties, '{{}}'::jsonb) || '{soil_json}'::jsonb WHERE id = '{zid_esc}';"
        )
    sql_lines.append("COMMIT;")
    sql_lines.append("SELECT count(*) FROM burn_zones WHERE properties ? 'soil_ph';")

    res = subprocess.run(
        ["docker", "exec", "-i", container, "psql", "-U", "reforest", "-d", "reforest", "-t", "-A"],
        input="\n".join(sql_lines),
        text=True,
        capture_output=True,
        check=True,
    )
    count = int(res.stdout.strip().splitlines()[-1])
    print(f"Synced soil properties to PostGIS ({container}): {count} zones have soil_ph")
    return count


def main() -> None:
    parser = argparse.ArgumentParser(description="Enrich zones GeoJSON with ISRIC SoilGrids soil data")
    parser.add_argument("--input", type=Path, default=DEFAULT_INPUT)
    parser.add_argument("--output", type=Path, default=DEFAULT_INPUT)
    parser.add_argument("--delay", type=float, default=0.25, help="Delay between SoilGrids requests (seconds)")
    parser.add_argument("--dry-run", action="store_true", help="Skip network calls and use offline fallback")
    parser.add_argument("--update-db", action="store_true", help="Sync soil properties into PostGIS burn_zones")
    parser.add_argument("--sync-only", action="store_true", help="Only sync existing GeoJSON soil fields to PostGIS")
    parser.add_argument("--pg-container", default="reforest-postgres", help="Docker container name for PostGIS")
    args = parser.parse_args()
    if args.sync_only:
        features = json.loads(args.input.read_text(encoding="utf-8")).get("features", [])
        sync_soil_to_postgis(features, container=args.pg_container)
        return
    features = enrich_geojson(args.input, args.output, delay_s=args.delay, dry_run=args.dry_run)
    if args.update_db:
        sync_soil_to_postgis(features, container=args.pg_container)


if __name__ == "__main__":
    main()
