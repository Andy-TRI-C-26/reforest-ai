-- Migration 003: Schema extensions for burn events, import batches, rejections, zone predictions, and nullable zone attributes

-- 1. Add origin and event_id to zones, make metric/spectral columns nullable
ALTER TABLE zones ADD COLUMN IF NOT EXISTS origin TEXT NOT NULL DEFAULT 'seed_demo' CHECK (origin IN ('seed_demo', 'gee_import', 'manual'));
ALTER TABLE zones ADD COLUMN IF NOT EXISTS event_id TEXT;

-- Make spectral/metric columns nullable
ALTER TABLE zones ALTER COLUMN nbr_pre DROP NOT NULL;
ALTER TABLE zones ALTER COLUMN nbr_post DROP NOT NULL;
ALTER TABLE zones ALTER COLUMN dnbr DROP NOT NULL;
ALTER TABLE zones ALTER COLUMN ndvi DROP NOT NULL;
ALTER TABLE zones ALTER COLUMN peat_depth_m DROP NOT NULL;
ALTER TABLE zones ALTER COLUMN canal_distance_m DROP NOT NULL;
ALTER TABLE zones ALTER COLUMN water_table_cm DROP NOT NULL;
ALTER TABLE zones ALTER COLUMN priority DROP NOT NULL;
ALTER TABLE zones ALTER COLUMN severity DROP NOT NULL;
ALTER TABLE zones ALTER COLUMN observed_at DROP NOT NULL;
ALTER TABLE zones ALTER COLUMN model_confidence DROP NOT NULL;

-- Fix any seed zones with negative longitudes if they exist in DB
UPDATE zones
SET 
    geom = ST_MakeValid(ST_ForcePolygonCCW(ST_Affine(geom, -1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0))),
    geometry_geojson = ST_AsGeoJSON(ST_MakeValid(ST_ForcePolygonCCW(ST_Affine(geom, -1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0))))::jsonb
WHERE ST_XMin(geom) < 0;

-- 2. Import Batches table
CREATE TABLE IF NOT EXISTS import_batches (
    id BIGSERIAL PRIMARY KEY,
    filename TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'done', 'failed')),
    rows_total INTEGER NOT NULL DEFAULT 0,
    rows_ok INTEGER NOT NULL DEFAULT 0,
    rows_rejected INTEGER NOT NULL DEFAULT 0,
    params JSONB NOT NULL DEFAULT '{}'::jsonb
);

-- 3. Import Rejections table
CREATE TABLE IF NOT EXISTS import_rejections (
    id BIGSERIAL PRIMARY KEY,
    batch_id BIGINT NOT NULL REFERENCES import_batches(id) ON DELETE CASCADE,
    row_index INTEGER NOT NULL,
    reason TEXT NOT NULL,
    raw JSONB NOT NULL
);

-- 4. Burn Events table
CREATE TABLE IF NOT EXISTS burn_events (
    id TEXT PRIMARY KEY,
    geom geometry(MultiPolygon, 4326) NOT NULL,
    centroid geometry(Point, 4326),
    area_ha DOUBLE PRECISION NOT NULL CHECK (area_ha > 0),
    fire_start DATE,
    fire_end DATE,
    year SMALLINT,
    source TEXT NOT NULL DEFAULT 'MODIS/061/MCD64A1',
    batch_id BIGINT REFERENCES import_batches(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_burn_events_geom ON burn_events USING GIST (geom);
CREATE INDEX IF NOT EXISTS idx_zones_origin ON zones(origin);
CREATE INDEX IF NOT EXISTS idx_zones_event_id ON zones(event_id);

-- 5. Zone Predictions table (for ML pipeline results)
CREATE TABLE IF NOT EXISTS zone_predictions (
    id BIGSERIAL PRIMARY KEY,
    zone_id TEXT NOT NULL REFERENCES zones(id) ON DELETE CASCADE,
    model_run_id BIGINT,
    severity_class TEXT NOT NULL,
    confidence DOUBLE PRECISION CHECK (confidence BETWEEN 0 AND 1),
    class_share JSONB,
    pixel_count INTEGER,
    valid_fraction DOUBLE PRECISION CHECK (valid_fraction BETWEEN 0 AND 1),
    mean_dnbr DOUBLE PRECISION,
    prediction_source TEXT NOT NULL DEFAULT 'random_forest',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_zone_predictions_zone ON zone_predictions(zone_id);
