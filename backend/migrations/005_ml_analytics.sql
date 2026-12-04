CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TABLE IF NOT EXISTS model_runs (
    id SERIAL PRIMARY KEY,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    status TEXT NOT NULL,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS burn_zones (
    id TEXT PRIMARY KEY,
    geom geometry(Geometry, 4326) NOT NULL,
    properties JSONB NOT NULL DEFAULT '{}'::jsonb,
    area_ha DOUBLE PRECISION,
    dnbr_mean DOUBLE PRECISION,
    ndvi_pre_mean DOUBLE PRECISION,
    ndvi_post_mean DOUBLE PRECISION,
    severity_class INTEGER,
    severity_label TEXT,
    model_confidence DOUBLE PRECISION,
    pixel_count INTEGER,
    last_run_id INTEGER REFERENCES model_runs(id),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE burn_zones ADD COLUMN IF NOT EXISTS properties JSONB NOT NULL DEFAULT '{}'::jsonb;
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
    id BIGSERIAL PRIMARY KEY,
    zone_id TEXT NOT NULL REFERENCES burn_zones(id) ON DELETE CASCADE,
    run_id INTEGER NOT NULL REFERENCES model_runs(id) ON DELETE CASCADE,
    predicted_class INTEGER,
    severity_label TEXT,
    confidence DOUBLE PRECISION,
    class_probabilities JSONB,
    feature_means JSONB,
    pixel_count INTEGER,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE zone_predictions ADD COLUMN IF NOT EXISTS run_id INTEGER REFERENCES model_runs(id);
ALTER TABLE zone_predictions ADD COLUMN IF NOT EXISTS predicted_class INTEGER;
ALTER TABLE zone_predictions ADD COLUMN IF NOT EXISTS severity_label TEXT;
ALTER TABLE zone_predictions ADD COLUMN IF NOT EXISTS confidence DOUBLE PRECISION;
ALTER TABLE zone_predictions ADD COLUMN IF NOT EXISTS class_probabilities JSONB;
ALTER TABLE zone_predictions ADD COLUMN IF NOT EXISTS feature_means JSONB;
ALTER TABLE zone_predictions ADD COLUMN IF NOT EXISTS pixel_count INTEGER;
ALTER TABLE zone_predictions ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now();
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'zone_predictions'::regclass
          AND confrelid = 'burn_zones'::regclass
          AND contype = 'f'
    ) THEN
        ALTER TABLE zone_predictions
            ADD CONSTRAINT zone_predictions_burn_zones_fk
            FOREIGN KEY (zone_id) REFERENCES burn_zones(id) NOT VALID;
    END IF;
END;
$$;
CREATE INDEX IF NOT EXISTS zone_predictions_run_idx ON zone_predictions (run_id);
CREATE INDEX IF NOT EXISTS idx_zone_predictions_zone ON zone_predictions (zone_id);

CREATE TABLE IF NOT EXISTS feature_importances (
    id SERIAL PRIMARY KEY,
    run_id INTEGER NOT NULL REFERENCES model_runs(id) ON DELETE CASCADE,
    feature_name TEXT NOT NULL,
    feature_group TEXT NOT NULL,
    importance DOUBLE PRECISION NOT NULL,
    rank INTEGER NOT NULL,
    UNIQUE (run_id, feature_name)
);

CREATE TABLE IF NOT EXISTS severity_contours (
    id BIGSERIAL PRIMARY KEY,
    run_id INTEGER NOT NULL REFERENCES model_runs(id) ON DELETE CASCADE,
    severity_class INTEGER NOT NULL CHECK (severity_class BETWEEN 1 AND 4),
    severity_label TEXT NOT NULL,
    area_ha DOUBLE PRECISION NOT NULL,
    geom geometry(Geometry, 4326) NOT NULL
);
CREATE INDEX IF NOT EXISTS severity_contours_geom_idx ON severity_contours USING GIST (geom);
CREATE INDEX IF NOT EXISTS severity_contours_run_idx ON severity_contours (run_id);

CREATE TABLE IF NOT EXISTS burned_area_ref (
    id TEXT PRIMARY KEY,
    geom geometry(Geometry, 4326) NOT NULL,
    properties JSONB NOT NULL DEFAULT '{}'::jsonb,
    source TEXT NOT NULL DEFAULT 'GEE_MCD64A1',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS burned_area_ref_geom_idx ON burned_area_ref USING GIST (geom);

CREATE TABLE IF NOT EXISTS hotspots (
    id BIGSERIAL PRIMARY KEY,
    geom geometry(Point, 4326) NOT NULL,
    latitude DOUBLE PRECISION NOT NULL,
    longitude DOUBLE PRECISION NOT NULL,
    acq_date DATE NOT NULL,
    acq_time TEXT NOT NULL DEFAULT '',
    satellite TEXT,
    instrument TEXT,
    confidence TEXT,
    frp DOUBLE PRECISION,
    daynight TEXT,
    source TEXT NOT NULL,
    UNIQUE (source, acq_date, acq_time, latitude, longitude)
);
CREATE INDEX IF NOT EXISTS hotspots_geom_idx ON hotspots USING GIST (geom);
CREATE INDEX IF NOT EXISTS hotspots_date_idx ON hotspots (acq_date);
