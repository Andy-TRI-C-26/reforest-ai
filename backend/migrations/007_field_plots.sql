-- Migration 007: Field plots table for ML model supervised training
CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TABLE IF NOT EXISTS field_plots (
    id              SERIAL PRIMARY KEY,
    geom            geometry(Point, 4326) NOT NULL,
    severity_class  INTEGER CHECK (severity_class BETWEEN 0 AND 4),
    cbi             DOUBLE PRECISION CHECK (cbi >= 0),
    properties      JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS field_plots_geom_idx ON field_plots USING GIST (geom);
