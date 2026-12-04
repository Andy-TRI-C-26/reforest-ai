-- Migration 004: Add GEE terrain/climate metrics and ML prediction columns to zones

ALTER TABLE zones ALTER COLUMN geom TYPE geometry(Geometry, 4326) USING geom::geometry(Geometry, 4326);
ALTER TABLE zones ADD COLUMN IF NOT EXISTS elevation_m DOUBLE PRECISION;
ALTER TABLE zones ADD COLUMN IF NOT EXISTS slope_deg DOUBLE PRECISION;
ALTER TABLE zones ADD COLUMN IF NOT EXISTS rain_post_mm DOUBLE PRECISION;
ALTER TABLE zones ADD COLUMN IF NOT EXISTS prediction_source TEXT;
ALTER TABLE zones ADD COLUMN IF NOT EXISTS model_run_id BIGINT;
ALTER TABLE zones ADD COLUMN IF NOT EXISTS pixel_count INTEGER;
ALTER TABLE zones ADD COLUMN IF NOT EXISTS class_share JSONB;
