# REFOREST AI Backend

Rust/Axum REST API supporting PostgreSQL/PostGIS and Mock repositories for KHDTK Tumbang Nusa and burned area management.

## Quick Start

```bash
cargo run
curl http://localhost:8080/health
curl http://localhost:8080/api/zones
curl http://localhost:8080/api/burn-events
```

## Burn Events Importer CLI

To import burn events (GeoJSON or CSV) from the command line:

```bash
cargo run --bin import-burn-events path/to/burn_events.geojson --zone-target-ha 250 --zone-min-ha 20
```

## API Endpoints

- `GET /health` - Health check
- `GET /api/zones` - List zones (supports query params: `limit`, `offset`, `bbox=minLon,minLat,maxLon,maxLat`, `event_id`, `origin`, `year`, `simplify`)
- `GET /api/zones/{zone_id}` - Zone detail
- `GET /api/zones/{zone_id}/predictions` - Historical model predictions and feature statistics for a zone
- `GET /api/burn-events` - List burn events
- `GET /api/burn-events/{event_id}` - Burn event detail
- `GET /api/burn-events/{event_id}/zones` - Zones generated for burn event
- `POST /api/burn-events/import` - Multipart upload endpoint for importing burn events (`file`, `zone_target_ha`, `zone_min_ha`, `zones_mode`)
- `GET /api/import-batches/{id}` - Import batch status & processing results
- `GET /api/model/metadata` - Model metadata and accuracy info
- `GET /api/model/runs` - Recent model run history
- `GET /api/severity-contours?run_id={id}` - GeoJSON severity polygons for a run (latest run by default)
- `GET /api/hotspots?start={date}&end={date}&limit={n}` - GeoJSON fire hotspots
- `GET /api/burned-area-reference?limit={n}` - GeoJSON GEE burned-area reference polygons

The geospatial frontend displays feature means, per-class area and prediction history
in the zone inspector. Severity contours, hotspots and burned-area references can be
enabled independently from the layer panel. The Postgres repository applies
`migrations/005_ml_analytics.sql` during connection startup.

## Running Tests & Checks

```bash
cargo fmt --check
cargo test
cargo clippy --all-targets --all-features -- -D warnings
```
