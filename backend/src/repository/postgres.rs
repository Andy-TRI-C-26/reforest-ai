use async_trait::async_trait;
use chrono::{DateTime, NaiveDate, Utc};
use geojson::Geometry;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sqlx::{postgres::PgPoolOptions, types::Json, PgPool, Row};

use crate::{
    error::AppError,
    models::{
        BurnEventDetail, BurnEventSummary, ImportBatchStatus, ImportParams, Zone, ZoneFilter,
    },
    repository::{parse_zone_parts, ZoneRepository},
};

const LATEST_MODEL_RUN_SQL: &str = r#"
SELECT id, created_at, status, metadata
FROM model_runs
ORDER BY id DESC
LIMIT 1
"#;

#[derive(Clone)]
pub struct PostgresZoneRepository {
    pool: PgPool,
}

impl PostgresZoneRepository {
    pub async fn connect(database_url: &str) -> Result<Self, sqlx::Error> {
        let pool = PgPoolOptions::new()
            .max_connections(10)
            .connect(database_url)
            .await?;

        // Run auto-migrations / ensure schema exists idempotently
        sqlx::raw_sql(
            r#"
            ALTER TABLE zones ALTER COLUMN geom TYPE geometry(Geometry, 4326) USING geom::geometry(Geometry, 4326);
            ALTER TABLE zones ADD COLUMN IF NOT EXISTS origin TEXT NOT NULL DEFAULT 'seed_demo';
            ALTER TABLE zones ADD COLUMN IF NOT EXISTS event_id TEXT;
            ALTER TABLE zones ADD COLUMN IF NOT EXISTS elevation_m DOUBLE PRECISION;
            ALTER TABLE zones ADD COLUMN IF NOT EXISTS slope_deg DOUBLE PRECISION;
            ALTER TABLE zones ADD COLUMN IF NOT EXISTS rain_post_mm DOUBLE PRECISION;
            ALTER TABLE zones ADD COLUMN IF NOT EXISTS prediction_source TEXT;
            ALTER TABLE zones ADD COLUMN IF NOT EXISTS model_run_id BIGINT;
            ALTER TABLE zones ADD COLUMN IF NOT EXISTS pixel_count INTEGER;
            ALTER TABLE zones ADD COLUMN IF NOT EXISTS class_share JSONB;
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

            CREATE TABLE IF NOT EXISTS import_rejections (
                id BIGSERIAL PRIMARY KEY,
                batch_id BIGINT NOT NULL REFERENCES import_batches(id) ON DELETE CASCADE,
                row_index INTEGER NOT NULL,
                reason TEXT NOT NULL,
                raw JSONB NOT NULL
            );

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

            "#,
        )
        .execute(&pool)
        .await?;

        sqlx::raw_sql(include_str!("../../migrations/005_ml_analytics.sql"))
            .execute(&pool)
            .await?;
        sqlx::raw_sql(include_str!("../../migrations/006_contributions.sql"))
            .execute(&pool)
            .await?;
        Ok(Self { pool })
    }

    pub fn from_pool(pool: PgPool) -> Self {
        Self { pool }
    }

    pub async fn close(&self) {
        self.pool.close().await;
    }
}

fn is_undefined_table(error: &sqlx::Error) -> bool {
    matches!(
        error,
        sqlx::Error::Database(db_err) if db_err.code().as_deref() == Some("42P01")
    )
}

fn row_to_zone(row: &sqlx::postgres::PgRow) -> Result<Zone, AppError> {
    let id: String = row.try_get("id").map_err(|err| {
        tracing::error!(error = %err, "failed to read zones.id");
        AppError::Internal
    })?;
    let geometry_json: Json<Value> = row.try_get("geometry").map_err(|err| {
        tracing::error!(zone_id = %id, error = %err, "failed to read zones.geom");
        AppError::Internal
    })?;
    let geometry: Geometry = serde_json::from_value(geometry_json.0).map_err(|err| {
        tracing::error!(zone_id = %id, error = %err, "invalid GeoJSON geometry in zones");
        AppError::InvalidZoneData(format!("geometri zona '{id}' tidak valid"))
    })?;

    let mut properties = serde_json::Map::new();
    properties.insert("id".to_owned(), json!(id));
    if let Ok(name) = row.try_get::<String, _>("name") {
        properties.insert("name".to_owned(), json!(name));
    }
    if let Ok(Some(sev)) = row.try_get::<Option<String>, _>("severity") {
        properties.insert("severity".to_owned(), json!(sev));
    }
    if let Ok(Some(pri)) = row.try_get::<Option<String>, _>("priority") {
        properties.insert("priority".to_owned(), json!(pri));
    }
    if let Ok(Some(obs)) = row.try_get::<Option<NaiveDate>, _>("observed_at") {
        properties.insert("observed_at".to_owned(), json!(obs.to_string()));
    }
    if let Ok(Some(conf)) = row.try_get::<Option<f64>, _>("model_confidence") {
        properties.insert("model_confidence".to_owned(), json!(conf));
    }
    if let Ok(Some(npre)) = row.try_get::<Option<f64>, _>("nbr_pre") {
        properties.insert("nbr_pre".to_owned(), json!(npre));
    }
    if let Ok(Some(npost)) = row.try_get::<Option<f64>, _>("nbr_post") {
        properties.insert("nbr_post".to_owned(), json!(npost));
    }
    if let Ok(Some(d)) = row.try_get::<Option<f64>, _>("dnbr") {
        properties.insert("dnbr".to_owned(), json!(d));
    }
    if let Ok(Some(d)) = row.try_get::<Option<f64>, _>("dnbr_mean") {
        properties.insert("dnbr_mean".to_owned(), json!(d));
    }
    if let Ok(Some(ndvi)) = row.try_get::<Option<f64>, _>("ndvi") {
        properties.insert("ndvi".to_owned(), json!(ndvi));
    }
    if let Ok(Some(peat)) = row.try_get::<Option<f64>, _>("peat_depth_m") {
        properties.insert("peat_depth_m".to_owned(), json!(peat));
    }
    if let Ok(Some(canal)) = row.try_get::<Option<f64>, _>("canal_distance_m") {
        properties.insert("canal_distance_m".to_owned(), json!(canal));
    }
    if let Ok(Some(wt)) = row.try_get::<Option<f64>, _>("water_table_cm") {
        properties.insert("water_table_cm".to_owned(), json!(wt));
    }
    if let Ok(orig) = row.try_get::<String, _>("origin") {
        properties.insert("origin".to_owned(), json!(orig));
    }
    if let Ok(Some(ev)) = row.try_get::<Option<String>, _>("event_id") {
        properties.insert("event_id".to_owned(), json!(ev));
    }
    if let Ok(Some(elev)) = row.try_get::<Option<f64>, _>("elevation_m") {
        properties.insert("elevation_m".to_owned(), json!(elev));
    }
    if let Ok(Some(slope)) = row.try_get::<Option<f64>, _>("slope_deg") {
        properties.insert("slope_deg".to_owned(), json!(slope));
    }
    if let Ok(Some(rain)) = row.try_get::<Option<f64>, _>("rain_post_mm") {
        properties.insert("rain_post_mm".to_owned(), json!(rain));
    }
    if let Ok(Some(src)) = row.try_get::<Option<String>, _>("prediction_source") {
        properties.insert("prediction_source".to_owned(), json!(src));
    }
    if let Ok(Some(run_id)) = row.try_get::<Option<i64>, _>("model_run_id") {
        properties.insert("model_run_id".to_owned(), json!(run_id));
    }
    if let Ok(Some(run_id)) = row.try_get::<Option<i64>, _>("last_run_id") {
        properties.insert("last_run_id".to_owned(), json!(run_id));
    }
    if let Ok(Some(px)) = row.try_get::<Option<i32>, _>("pixel_count") {
        properties.insert("pixel_count".to_owned(), json!(px));
    }
    if let Ok(Some(share)) = row.try_get::<Option<Json<Value>>, _>("class_share") {
        properties.insert("class_share".to_owned(), share.0);
    }
    for (column, property) in [
        ("ndvi_pre_mean", "ndvi_pre_mean"),
        ("ndvi_post_mean", "ndvi_post_mean"),
    ] {
        if let Ok(Some(value)) = row.try_get::<Option<f64>, _>(column) {
            properties.insert(property.to_owned(), json!(value));
        }
    }
    if let Ok(Some(value)) = row.try_get::<Option<i32>, _>("severity_class") {
        properties.insert("severity_class".to_owned(), json!(value));
    }
    for column in ["feature_means", "class_probabilities", "area_by_class_ha"] {
        if let Ok(Some(value)) = row.try_get::<Option<Json<Value>>, _>(column) {
            properties.insert(column.to_owned(), value.0);
        }
    }
    for column in ["soil_type", "soil_wrb_class", "soil_source"] {
        if let Ok(Some(value)) = row.try_get::<Option<String>, _>(column) {
            properties.insert(column.to_owned(), json!(value));
        }
    }
    for column in ["soil_ph", "soil_soc_g_kg", "soil_clay_pct", "soil_sand_pct"] {
        if let Ok(Some(value)) = row.try_get::<Option<f64>, _>(column) {
            properties.insert(column.to_owned(), json!(value));
        }
    }

    let area_ha: Option<f64> = row.try_get("area_ha").ok();

    parse_zone_parts(
        id,
        geometry,
        &properties,
        area_ha,
        Some(NaiveDate::from_ymd_opt(2026, 11, 23).unwrap()),
    )
    .map_err(AppError::InvalidZoneData)
}

#[async_trait]
impl ZoneRepository for PostgresZoneRepository {
    async fn list_zones_filtered(&self, filter: &ZoneFilter) -> Result<Vec<Zone>, AppError> {
        let limit = filter.limit.unwrap_or(500).min(5000);
        let offset = filter.offset.unwrap_or(0);

        let query_str = r#"
        SELECT
            COALESCE(z.id, bz.id) AS id,
            COALESCE(z.name, bz.properties->>'name', bz.id) AS name,
            COALESCE(
                CASE WHEN $1::double precision IS NOT NULL THEN ST_AsGeoJSON(ST_SimplifyPreserveTopology(COALESCE(z.geom, bz.geom), $1))::json
                     ELSE ST_AsGeoJSON(COALESCE(z.geom, bz.geom))::json
                END
            ) AS geometry,
            COALESCE(bz.area_ha, z.area_ha, NULLIF(bz.properties->>'area_ha', '')::double precision,
                ST_Area(COALESCE(z.geom, bz.geom)::geography) / 10000.0) AS area_ha,
            COALESCE(z.nbr_pre, NULLIF(bz.properties->>'nbr_pre', '')::double precision) AS nbr_pre,
            COALESCE(z.nbr_post, NULLIF(bz.properties->>'nbr_post', '')::double precision) AS nbr_post,
            COALESCE(bz.dnbr_mean, z.dnbr, NULLIF(bz.properties->>'dnbr', '')::double precision) AS dnbr,
            COALESCE(bz.dnbr_mean, z.dnbr, NULLIF(bz.properties->>'dnbr_mean', '')::double precision) AS dnbr_mean,
            COALESCE(z.ndvi, NULLIF(bz.properties->>'ndvi', '')::double precision) AS ndvi,
            COALESCE(z.peat_depth_m, NULLIF(bz.properties->>'peat_depth_m', '')::double precision) AS peat_depth_m,
            COALESCE(z.canal_distance_m, NULLIF(bz.properties->>'canal_distance_m', '')::double precision) AS canal_distance_m,
            COALESCE(z.water_table_cm, NULLIF(bz.properties->>'water_table_cm', '')::double precision) AS water_table_cm,
            COALESCE(z.priority::text, bz.properties->>'priority',
                CASE WHEN COALESCE(bz.severity_label, z.severity::text) IN ('Keparahan Tinggi', 'Keparahan Sedang-Tinggi')
                    THEN 'PRIORITY_1'
                    WHEN COALESCE(bz.severity_label, z.severity::text) = 'Keparahan Sedang-Rendah'
                    THEN 'PRIORITY_2' ELSE 'PRIORITY_3' END) AS priority,
            COALESCE(bz.severity_label, z.severity::text, bz.properties->>'severity_label',
                bz.properties->>'severity', 'Keparahan Sedang-Rendah') AS severity,
            COALESCE(z.observed_at, NULLIF(bz.properties->>'observed_at', '')::date) AS observed_at,
            COALESCE(bz.model_confidence, z.model_confidence,
                NULLIF(bz.properties->>'model_confidence', '')::double precision) AS model_confidence,
            COALESCE(z.origin, bz.properties->>'origin', 'gee_import') AS origin,
            COALESCE(z.event_id, bz.properties->>'event_id') AS event_id,
            COALESCE(z.elevation_m, NULLIF(bz.properties->>'elevation_m', '')::double precision) AS elevation_m,
            COALESCE(z.slope_deg, NULLIF(bz.properties->>'slope_deg', '')::double precision) AS slope_deg,
            COALESCE(z.rain_post_mm, NULLIF(bz.properties->>'rain_post_mm', '')::double precision) AS rain_post_mm,
            COALESCE(z.prediction_source, bz.properties->>'prediction_source') AS prediction_source,
            COALESCE(bz.last_run_id, z.model_run_id, NULLIF(bz.properties->>'model_run_id', '')::bigint) AS model_run_id,
            COALESCE(bz.last_run_id, z.model_run_id, NULLIF(bz.properties->>'model_run_id', '')::bigint) AS last_run_id,
            COALESCE(bz.pixel_count, z.pixel_count, NULLIF(bz.properties->>'pixel_count', '')::integer) AS pixel_count,
            COALESCE(z.class_share, bz.properties->'class_share') AS class_share,
            bz.ndvi_pre_mean, bz.ndvi_post_mean, bz.severity_class,
            bz.properties->'feature_means' AS feature_means,
            bz.properties->'class_probabilities' AS class_probabilities,
            bz.properties->'area_by_class_ha' AS area_by_class_ha,
            bz.properties->>'soil_type' AS soil_type,
            bz.properties->>'soil_wrb_class' AS soil_wrb_class,
            NULLIF(bz.properties->>'soil_ph', '')::double precision AS soil_ph,
            NULLIF(bz.properties->>'soil_soc_g_kg', '')::double precision AS soil_soc_g_kg,
            NULLIF(bz.properties->>'soil_clay_pct', '')::double precision AS soil_clay_pct,
            NULLIF(bz.properties->>'soil_sand_pct', '')::double precision AS soil_sand_pct,
            bz.properties->>'soil_source' AS soil_source
        FROM zones z
        FULL OUTER JOIN burn_zones bz ON bz.id = z.id
        WHERE ($2::text IS NULL OR COALESCE(z.origin, bz.properties->>'origin', 'gee_import') = $2)
          AND ($3::text IS NULL OR COALESCE(z.event_id, bz.properties->>'event_id') = $3)
          AND ($4::integer IS NULL OR EXTRACT(YEAR FROM COALESCE(z.observed_at, NULLIF(bz.properties->>'observed_at', '')::date)) = $4)
          AND ($5::text IS NULL OR ST_Intersects(COALESCE(z.geom, bz.geom), ST_MakeEnvelope($6, $7, $8, $9, 4326)))
        ORDER BY COALESCE(z.id, bz.id)
        LIMIT $10 OFFSET $11
        "#;

        let simplify = filter.simplify;
        let origin = filter.origin.as_deref();
        let event_id = filter.event_id.as_deref();
        let year = filter.year;

        let (min_lon, min_lat, max_lon, max_lat) = match filter.bbox {
            Some(b) => (Some(b.0), Some(b.1), Some(b.2), Some(b.3)),
            None => (None, None, None, None),
        };
        let has_bbox = min_lon.is_some();

        let rows = match sqlx::query(query_str)
            .bind(simplify)
            .bind(origin)
            .bind(event_id)
            .bind(year)
            .bind(if has_bbox { Some("bbox") } else { None })
            .bind(min_lon.unwrap_or(0.0))
            .bind(min_lat.unwrap_or(0.0))
            .bind(max_lon.unwrap_or(0.0))
            .bind(max_lat.unwrap_or(0.0))
            .bind(limit)
            .bind(offset)
            .fetch_all(&self.pool)
            .await
        {
            Ok(rows) => rows,
            Err(err) if is_undefined_table(&err) => {
                tracing::warn!("tabel zones belum tersedia; mengembalikan daftar kosong");
                return Ok(vec![]);
            }
            Err(err) => {
                tracing::error!(error = %err, "query daftar zona filtered gagal");
                return Err(AppError::Internal);
            }
        };

        rows.iter().map(row_to_zone).collect()
    }

    async fn get_zone(&self, zone_id: &str) -> Result<Option<Zone>, AppError> {
        let query_str = r#"
        SELECT
            COALESCE(z.id, bz.id) AS id,
            COALESCE(z.name, bz.properties->>'name', bz.id) AS name,
            ST_AsGeoJSON(COALESCE(z.geom, bz.geom))::json AS geometry,
            COALESCE(bz.area_ha, z.area_ha, NULLIF(bz.properties->>'area_ha', '')::double precision,
                ST_Area(COALESCE(z.geom, bz.geom)::geography) / 10000.0) AS area_ha,
            COALESCE(z.nbr_pre, NULLIF(bz.properties->>'nbr_pre', '')::double precision) AS nbr_pre,
            COALESCE(z.nbr_post, NULLIF(bz.properties->>'nbr_post', '')::double precision) AS nbr_post,
            COALESCE(bz.dnbr_mean, z.dnbr, NULLIF(bz.properties->>'dnbr', '')::double precision) AS dnbr,
            COALESCE(bz.dnbr_mean, z.dnbr, NULLIF(bz.properties->>'dnbr_mean', '')::double precision) AS dnbr_mean,
            COALESCE(z.ndvi, NULLIF(bz.properties->>'ndvi', '')::double precision) AS ndvi,
            COALESCE(z.peat_depth_m, NULLIF(bz.properties->>'peat_depth_m', '')::double precision) AS peat_depth_m,
            COALESCE(z.canal_distance_m, NULLIF(bz.properties->>'canal_distance_m', '')::double precision) AS canal_distance_m,
            COALESCE(z.water_table_cm, NULLIF(bz.properties->>'water_table_cm', '')::double precision) AS water_table_cm,
            COALESCE(z.priority::text, bz.properties->>'priority',
                CASE WHEN COALESCE(bz.severity_label, z.severity::text) IN ('Keparahan Tinggi', 'Keparahan Sedang-Tinggi')
                    THEN 'PRIORITY_1'
                    WHEN COALESCE(bz.severity_label, z.severity::text) = 'Keparahan Sedang-Rendah'
                    THEN 'PRIORITY_2' ELSE 'PRIORITY_3' END) AS priority,
            COALESCE(bz.severity_label, z.severity::text, bz.properties->>'severity_label',
                bz.properties->>'severity', 'Keparahan Sedang-Rendah') AS severity,
            COALESCE(z.observed_at, NULLIF(bz.properties->>'observed_at', '')::date) AS observed_at,
            COALESCE(bz.model_confidence, z.model_confidence,
                NULLIF(bz.properties->>'model_confidence', '')::double precision) AS model_confidence,
            COALESCE(z.origin, bz.properties->>'origin', 'gee_import') AS origin,
            COALESCE(z.event_id, bz.properties->>'event_id') AS event_id,
            COALESCE(z.elevation_m, NULLIF(bz.properties->>'elevation_m', '')::double precision) AS elevation_m,
            COALESCE(z.slope_deg, NULLIF(bz.properties->>'slope_deg', '')::double precision) AS slope_deg,
            COALESCE(z.rain_post_mm, NULLIF(bz.properties->>'rain_post_mm', '')::double precision) AS rain_post_mm,
            COALESCE(z.prediction_source, bz.properties->>'prediction_source') AS prediction_source,
            COALESCE(bz.last_run_id, z.model_run_id, NULLIF(bz.properties->>'model_run_id', '')::bigint) AS model_run_id,
            COALESCE(bz.last_run_id, z.model_run_id, NULLIF(bz.properties->>'model_run_id', '')::bigint) AS last_run_id,
            COALESCE(bz.pixel_count, z.pixel_count, NULLIF(bz.properties->>'pixel_count', '')::integer) AS pixel_count,
            COALESCE(z.class_share, bz.properties->'class_share') AS class_share,
            bz.ndvi_pre_mean, bz.ndvi_post_mean, bz.severity_class,
            bz.properties->'feature_means' AS feature_means,
            bz.properties->'class_probabilities' AS class_probabilities,
            bz.properties->'area_by_class_ha' AS area_by_class_ha,
            bz.properties->>'soil_type' AS soil_type,
            bz.properties->>'soil_wrb_class' AS soil_wrb_class,
            NULLIF(bz.properties->>'soil_ph', '')::double precision AS soil_ph,
            NULLIF(bz.properties->>'soil_soc_g_kg', '')::double precision AS soil_soc_g_kg,
            NULLIF(bz.properties->>'soil_clay_pct', '')::double precision AS soil_clay_pct,
            NULLIF(bz.properties->>'soil_sand_pct', '')::double precision AS soil_sand_pct,
            bz.properties->>'soil_source' AS soil_source
        FROM zones z
        FULL OUTER JOIN burn_zones bz ON bz.id = z.id
        WHERE COALESCE(z.id, bz.id) = $1
        "#;

        let row = match sqlx::query(query_str)
            .bind(zone_id)
            .fetch_optional(&self.pool)
            .await
        {
            Ok(row) => row,
            Err(err) if is_undefined_table(&err) => {
                tracing::warn!("tabel zones belum tersedia; mengembalikan 404 untuk zona");
                return Ok(None);
            }
            Err(err) => {
                tracing::error!(zone_id = %zone_id, error = %err, "query detail zona gagal");
                return Err(AppError::Internal);
            }
        };

        row.as_ref().map(row_to_zone).transpose()
    }

    async fn get_model_metadata(&self) -> Result<Value, AppError> {
        let row = match sqlx::query(LATEST_MODEL_RUN_SQL)
            .fetch_optional(&self.pool)
            .await
        {
            Ok(row) => row,
            Err(err) if is_undefined_table(&err) => {
                tracing::warn!(
                    "tabel model_runs belum tersedia; mengembalikan status not_available"
                );
                return Ok(empty_model_metadata_response());
            }
            Err(err) => {
                tracing::error!(error = %err, "query model_runs gagal");
                return Err(AppError::Internal);
            }
        };

        let Some(row) = row else {
            return Ok(empty_model_metadata_response());
        };

        let run_id: i32 = row.try_get("id").map_err(|err| {
            tracing::error!(error = %err, "failed to read model_runs.id");
            AppError::Internal
        })?;
        let created_at: DateTime<Utc> = row.try_get("created_at").map_err(|err| {
            tracing::error!(error = %err, "failed to read model_runs.created_at");
            AppError::Internal
        })?;
        let status: String = row.try_get("status").map_err(|err| {
            tracing::error!(error = %err, "failed to read model_runs.status");
            AppError::Internal
        })?;
        let metadata_json: Json<Value> = row.try_get("metadata").map_err(|err| {
            tracing::error!(error = %err, "failed to read model_runs.metadata");
            AppError::Internal
        })?;

        let mut metadata = metadata_json.0;
        if let Some(obj) = metadata.as_object_mut() {
            obj.entry("status").or_insert_with(|| Value::String(status));
            obj.insert("model_run_id".to_owned(), json!(run_id));
            obj.entry("created_at")
                .or_insert_with(|| Value::String(created_at.to_rfc3339()));
        }

        let importance_rows = match sqlx::query(
            "SELECT feature_name, feature_group, importance, rank \
             FROM feature_importances WHERE run_id = $1 ORDER BY rank",
        )
        .bind(run_id)
        .fetch_all(&self.pool)
        .await
        {
            Ok(rows) => rows,
            Err(err) if is_undefined_table(&err) => Vec::new(),
            Err(err) => {
                tracing::error!(error = %err, "query feature_importances gagal");
                return Err(AppError::Internal);
            }
        };
        if !importance_rows.is_empty() {
            let features = importance_rows
                .iter()
                .map(|row| {
                    Ok(json!({
                        "feature": row.try_get::<String, _>("feature_name").map_err(|err| {
                            tracing::error!(error = %err, "failed to read feature_importances.feature_name");
                            AppError::Internal
                        })?,
                        "feature_group": row.try_get::<String, _>("feature_group").map_err(|err| {
                            tracing::error!(error = %err, "failed to read feature_importances.feature_group");
                            AppError::Internal
                        })?,
                        "importance": row.try_get::<f64, _>("importance").map_err(|err| {
                            tracing::error!(error = %err, "failed to read feature_importances.importance");
                            AppError::Internal
                        })?,
                        "rank": row.try_get::<i32, _>("rank").map_err(|err| {
                            tracing::error!(error = %err, "failed to read feature_importances.rank");
                            AppError::Internal
                        })?
                    }))
                })
                .collect::<Result<Vec<_>, AppError>>()?;
            if let Some(obj) = metadata.as_object_mut() {
                obj.insert("feature_importance".to_owned(), json!(features));
            }
        }

        Ok(metadata)
    }

    async fn get_model_runs(&self) -> Result<Value, AppError> {
        let rows = match sqlx::query(
            "SELECT id, created_at, status, metadata FROM model_runs ORDER BY id DESC LIMIT 50",
        )
        .fetch_all(&self.pool)
        .await
        {
            Ok(rows) => rows,
            Err(err) if is_undefined_table(&err) => return Ok(json!([])),
            Err(err) => {
                tracing::error!(error = %err, "query riwayat model_runs gagal");
                return Err(AppError::Internal);
            }
        };
        let runs = rows
            .iter()
            .map(|row| {
                Ok(json!({
                    "id": row.try_get::<i32, _>("id").map_err(|err| {
                        tracing::error!(error = %err, "failed to read model_runs.id");
                        AppError::Internal
                    })?,
                    "created_at": row.try_get::<DateTime<Utc>, _>("created_at").map_err(|err| {
                        tracing::error!(error = %err, "failed to read model_runs.created_at");
                        AppError::Internal
                    })?,
                    "status": row.try_get::<String, _>("status").map_err(|err| {
                        tracing::error!(error = %err, "failed to read model_runs.status");
                        AppError::Internal
                    })?,
                    "metadata": row.try_get::<Json<Value>, _>("metadata").map_err(|err| {
                        tracing::error!(error = %err, "failed to read model_runs.metadata");
                        AppError::Internal
                    })?.0
                }))
            })
            .collect::<Result<Vec<_>, AppError>>()?;
        Ok(json!(runs))
    }

    async fn get_zone_predictions(&self, zone_id: &str) -> Result<Value, AppError> {
        let rows = match sqlx::query(
            r#"
            SELECT id, run_id, predicted_class, severity_label, confidence,
                   class_probabilities, feature_means, pixel_count, created_at
            FROM zone_predictions
            WHERE zone_id = $1
            ORDER BY created_at DESC, id DESC
            LIMIT 100
            "#,
        )
        .bind(zone_id)
        .fetch_all(&self.pool)
        .await
        {
            Ok(rows) => rows,
            Err(err) if is_undefined_table(&err) => return Ok(json!([])),
            Err(err) => {
                tracing::error!(zone_id = %zone_id, error = %err, "query histori prediksi zona gagal");
                return Err(AppError::Internal);
            }
        };

        let predictions = rows
            .iter()
            .map(|row| {
                let json_column = |name| -> Result<Option<Value>, AppError> {
                    row.try_get::<Option<Json<Value>>, _>(name)
                        .map(|value| value.map(|json| json.0))
                        .map_err(|err| {
                            tracing::error!(column = name, error = %err, "failed to read zone_predictions JSON");
                            AppError::Internal
                        })
                };
                Ok(json!({
                    "id": row.try_get::<i64, _>("id").map_err(|err| {
                        tracing::error!(error = %err, "failed to read zone_predictions.id");
                        AppError::Internal
                    })?,
                    "run_id": row.try_get::<Option<i32>, _>("run_id").map_err(|err| {
                        tracing::error!(error = %err, "failed to read zone_predictions.run_id");
                        AppError::Internal
                    })?,
                    "predicted_class": row.try_get::<Option<i32>, _>("predicted_class").map_err(|err| {
                        tracing::error!(error = %err, "failed to read zone_predictions.predicted_class");
                        AppError::Internal
                    })?,
                    "severity_label": row.try_get::<Option<String>, _>("severity_label").map_err(|err| {
                        tracing::error!(error = %err, "failed to read zone_predictions.severity_label");
                        AppError::Internal
                    })?,
                    "confidence": row.try_get::<Option<f64>, _>("confidence").map_err(|err| {
                        tracing::error!(error = %err, "failed to read zone_predictions.confidence");
                        AppError::Internal
                    })?,
                    "class_probabilities": json_column("class_probabilities")?,
                    "feature_means": json_column("feature_means")?,
                    "pixel_count": row.try_get::<Option<i32>, _>("pixel_count").map_err(|err| {
                        tracing::error!(error = %err, "failed to read zone_predictions.pixel_count");
                        AppError::Internal
                    })?,
                    "created_at": row.try_get::<DateTime<Utc>, _>("created_at").map_err(|err| {
                        tracing::error!(error = %err, "failed to read zone_predictions.created_at");
                        AppError::Internal
                    })?
                }))
            })
            .collect::<Result<Vec<_>, AppError>>()?;
        Ok(json!(predictions))
    }

    async fn get_severity_contours(&self, run_id: Option<i32>) -> Result<Value, AppError> {
        let rows = match sqlx::query(
            r#"
            SELECT id, run_id, severity_class, severity_label, area_ha,
                   ST_AsGeoJSON(geom)::json AS geometry
            FROM severity_contours
            WHERE run_id = COALESCE($1, (SELECT MAX(id) FROM model_runs))
            ORDER BY severity_class, id
            LIMIT 10000
            "#,
        )
        .bind(run_id)
        .fetch_all(&self.pool)
        .await
        {
            Ok(rows) => rows,
            Err(err) if is_undefined_table(&err) => {
                return Ok(json!({"type": "FeatureCollection", "features": []}))
            }
            Err(err) => {
                tracing::error!(error = %err, "query kontur keparahan gagal");
                return Err(AppError::Internal);
            }
        };
        let features = rows
            .iter()
            .map(|row| {
                let geometry: Json<Value> = row.try_get("geometry").map_err(|err| {
                    tracing::error!(error = %err, "failed to read severity_contours.geometry");
                    AppError::Internal
                })?;
                Ok(json!({
                    "type": "Feature",
                    "id": row.try_get::<i64, _>("id").map_err(|err| {
                        tracing::error!(error = %err, "failed to read severity_contours.id");
                        AppError::Internal
                    })?,
                    "geometry": geometry.0,
                    "properties": {
                        "run_id": row.try_get::<i32, _>("run_id").map_err(|err| {
                            tracing::error!(error = %err, "failed to read severity_contours.run_id");
                            AppError::Internal
                        })?,
                        "severity_class": row.try_get::<i32, _>("severity_class").map_err(|err| {
                            tracing::error!(error = %err, "failed to read severity_contours.severity_class");
                            AppError::Internal
                        })?,
                        "severity_label": row.try_get::<String, _>("severity_label").map_err(|err| {
                            tracing::error!(error = %err, "failed to read severity_contours.severity_label");
                            AppError::Internal
                        })?,
                        "area_ha": row.try_get::<f64, _>("area_ha").map_err(|err| {
                            tracing::error!(error = %err, "failed to read severity_contours.area_ha");
                            AppError::Internal
                        })?
                    }
                }))
            })
            .collect::<Result<Vec<_>, AppError>>()?;
        Ok(json!({"type": "FeatureCollection", "features": features}))
    }

    async fn get_hotspots(
        &self,
        start: Option<NaiveDate>,
        end: Option<NaiveDate>,
        limit: i64,
    ) -> Result<Value, AppError> {
        let rows = match sqlx::query(
            r#"
            SELECT id, ST_AsGeoJSON(geom)::json AS geometry, latitude, longitude,
                   acq_date, acq_time, satellite, instrument, confidence, frp,
                   daynight, source
            FROM hotspots
            WHERE ($1::date IS NULL OR acq_date >= $1)
              AND ($2::date IS NULL OR acq_date <= $2)
            ORDER BY acq_date DESC, id DESC
            LIMIT $3
            "#,
        )
        .bind(start)
        .bind(end)
        .bind(limit.clamp(1, 5000))
        .fetch_all(&self.pool)
        .await
        {
            Ok(rows) => rows,
            Err(err) if is_undefined_table(&err) => {
                return Ok(json!({"type": "FeatureCollection", "features": []}))
            }
            Err(err) => {
                tracing::error!(error = %err, "query hotspot gagal");
                return Err(AppError::Internal);
            }
        };
        let features = rows
            .iter()
            .map(|row| {
                let geometry: Json<Value> = row.try_get("geometry").map_err(|err| {
                    tracing::error!(error = %err, "failed to read hotspots.geometry");
                    AppError::Internal
                })?;
                Ok(json!({
                    "type": "Feature",
                    "id": row.try_get::<i64, _>("id").map_err(|err| {
                        tracing::error!(error = %err, "failed to read hotspots.id");
                        AppError::Internal
                    })?,
                    "geometry": geometry.0,
                    "properties": {
                        "latitude": row.try_get::<f64, _>("latitude").map_err(|err| {
                            tracing::error!(error = %err, "failed to read hotspots.latitude");
                            AppError::Internal
                        })?,
                        "longitude": row.try_get::<f64, _>("longitude").map_err(|err| {
                            tracing::error!(error = %err, "failed to read hotspots.longitude");
                            AppError::Internal
                        })?,
                        "acq_date": row.try_get::<NaiveDate, _>("acq_date").map_err(|err| {
                            tracing::error!(error = %err, "failed to read hotspots.acq_date");
                            AppError::Internal
                        })?,
                        "acq_time": row.try_get::<String, _>("acq_time").map_err(|err| {
                            tracing::error!(error = %err, "failed to read hotspots.acq_time");
                            AppError::Internal
                        })?,
                        "satellite": row.try_get::<Option<String>, _>("satellite").map_err(|err| {
                            tracing::error!(error = %err, "failed to read hotspots.satellite");
                            AppError::Internal
                        })?,
                        "instrument": row.try_get::<Option<String>, _>("instrument").map_err(|err| {
                            tracing::error!(error = %err, "failed to read hotspots.instrument");
                            AppError::Internal
                        })?,
                        "confidence": row.try_get::<Option<String>, _>("confidence").map_err(|err| {
                            tracing::error!(error = %err, "failed to read hotspots.confidence");
                            AppError::Internal
                        })?,
                        "frp": row.try_get::<Option<f64>, _>("frp").map_err(|err| {
                            tracing::error!(error = %err, "failed to read hotspots.frp");
                            AppError::Internal
                        })?,
                        "daynight": row.try_get::<Option<String>, _>("daynight").map_err(|err| {
                            tracing::error!(error = %err, "failed to read hotspots.daynight");
                            AppError::Internal
                        })?,
                        "source": row.try_get::<String, _>("source").map_err(|err| {
                            tracing::error!(error = %err, "failed to read hotspots.source");
                            AppError::Internal
                        })?
                    }
                }))
            })
            .collect::<Result<Vec<_>, AppError>>()?;
        Ok(json!({"type": "FeatureCollection", "features": features}))
    }

    async fn get_burned_area_reference(&self, limit: i64) -> Result<Value, AppError> {
        let rows = match sqlx::query(
            r#"
            SELECT id, ST_AsGeoJSON(geom)::json AS geometry, properties, source
            FROM burned_area_ref ORDER BY created_at DESC, id LIMIT $1
            "#,
        )
        .bind(limit.clamp(1, 5000))
        .fetch_all(&self.pool)
        .await
        {
            Ok(rows) => rows,
            Err(err) if is_undefined_table(&err) => {
                return Ok(json!({"type": "FeatureCollection", "features": []}))
            }
            Err(err) => {
                tracing::error!(error = %err, "query burned_area_ref gagal");
                return Err(AppError::Internal);
            }
        };
        let features = rows
            .iter()
            .map(|row| {
                let geometry: Json<Value> = row.try_get("geometry").map_err(|err| {
                    tracing::error!(error = %err, "failed to read burned_area_ref.geometry");
                    AppError::Internal
                })?;
                let mut properties: Value = row
                    .try_get::<Json<Value>, _>("properties")
                    .map_err(|err| {
                        tracing::error!(error = %err, "failed to read burned_area_ref.properties");
                        AppError::Internal
                    })?
                    .0;
                if let Some(obj) = properties.as_object_mut() {
                    obj.insert(
                        "source".to_owned(),
                        json!(row.try_get::<String, _>("source").map_err(|err| {
                            tracing::error!(error = %err, "failed to read burned_area_ref.source");
                            AppError::Internal
                        })?),
                    );
                }
                Ok(json!({
                    "type": "Feature",
                    "id": row.try_get::<String, _>("id").map_err(|err| {
                        tracing::error!(error = %err, "failed to read burned_area_ref.id");
                        AppError::Internal
                    })?,
                    "geometry": geometry.0,
                    "properties": properties
                }))
            })
            .collect::<Result<Vec<_>, AppError>>()?;
        Ok(json!({"type": "FeatureCollection", "features": features}))
    }

    async fn get_contributions(&self) -> Result<Value, AppError> {
        let row = match sqlx::query("SELECT payload FROM contributions ORDER BY id DESC LIMIT 1")
            .fetch_optional(&self.pool)
            .await
        {
            Ok(Some(row)) => row,
            Ok(None) => return Err(AppError::ContributionsNotFound),
            Err(error) => {
                tracing::error!(error = %error, "failed to get contributions");
                return Err(AppError::Internal);
            }
        };
        let payload: Json<Value> = row.try_get("payload").map_err(|error| {
            tracing::error!(error = %error, "failed to read contributions.payload");
            AppError::Internal
        })?;
        let partners = payload.0.get("partners").and_then(Value::as_array);
        if !partners.is_some_and(|items| !items.is_empty()) {
            return Err(AppError::ContributionsNotFound);
        }
        Ok(payload.0)
    }

    async fn list_burn_events(&self) -> Result<Vec<BurnEventSummary>, AppError> {
        let rows = match sqlx::query(
            "SELECT id, area_ha, fire_start, fire_end, year, source, created_at FROM burn_events ORDER BY created_at DESC"
        )
        .fetch_all(&self.pool)
        .await {
            Ok(rows) => rows,
            Err(err) if is_undefined_table(&err) => return Ok(vec![]),
            Err(err) => {
                tracing::error!(error = %err, "failed to list burn events");
                return Err(AppError::Internal);
            }
        };

        let mut events = Vec::new();
        for r in rows {
            events.push(BurnEventSummary {
                id: r.try_get("id").unwrap_or_default(),
                area_ha: r.try_get("area_ha").unwrap_or(0.0),
                fire_start: r.try_get("fire_start").ok(),
                fire_end: r.try_get("fire_end").ok(),
                year: r.try_get("year").ok(),
                source: r
                    .try_get("source")
                    .unwrap_or_else(|_| "MODIS/061/MCD64A1".to_owned()),
                created_at: r.try_get("created_at").unwrap_or_else(|_| Utc::now()),
            });
        }
        Ok(events)
    }

    async fn get_burn_event(&self, event_id: &str) -> Result<Option<BurnEventDetail>, AppError> {
        let row = match sqlx::query(
            "SELECT id, ST_AsGeoJSON(geom)::json AS geometry, area_ha, fire_start, fire_end, year, source, batch_id, created_at FROM burn_events WHERE id = $1"
        )
        .bind(event_id)
        .fetch_optional(&self.pool)
        .await {
            Ok(row) => row,
            Err(err) if is_undefined_table(&err) => return Ok(None),
            Err(err) => {
                tracing::error!(error = %err, "failed to get burn event");
                return Err(AppError::Internal);
            }
        };

        let Some(r) = row else {
            return Ok(None);
        };
        let geom_json: Json<Value> = match r.try_get("geometry") {
            Ok(g) => g,
            Err(_) => return Ok(None),
        };
        let geometry: Geometry = match serde_json::from_value(geom_json.0) {
            Ok(g) => g,
            Err(_) => {
                return Err(AppError::InvalidZoneData(
                    "invalid burn event geometry".to_owned(),
                ))
            }
        };

        Ok(Some(BurnEventDetail {
            id: r.try_get("id").unwrap_or_default(),
            geometry,
            area_ha: r.try_get("area_ha").unwrap_or(0.0),
            fire_start: r.try_get("fire_start").ok(),
            fire_end: r.try_get("fire_end").ok(),
            year: r.try_get("year").ok(),
            source: r
                .try_get("source")
                .unwrap_or_else(|_| "MODIS/061/MCD64A1".to_owned()),
            batch_id: r.try_get("batch_id").ok(),
            created_at: r.try_get("created_at").unwrap_or_else(|_| Utc::now()),
        }))
    }

    async fn get_burn_event_zones(&self, event_id: &str) -> Result<Vec<Zone>, AppError> {
        let rows = match sqlx::query(
            r#"
            SELECT
                COALESCE(z.id, bz.id) AS id,
                COALESCE(z.name, bz.properties->>'name', bz.id) AS name,
                ST_AsGeoJSON(COALESCE(z.geom, bz.geom))::json AS geometry,
                COALESCE(bz.area_ha, z.area_ha, NULLIF(bz.properties->>'area_ha', '')::double precision,
                    ST_Area(COALESCE(z.geom, bz.geom)::geography) / 10000.0) AS area_ha,
                COALESCE(z.nbr_pre, NULLIF(bz.properties->>'nbr_pre', '')::double precision) AS nbr_pre,
                COALESCE(z.nbr_post, NULLIF(bz.properties->>'nbr_post', '')::double precision) AS nbr_post,
                COALESCE(bz.dnbr_mean, z.dnbr, NULLIF(bz.properties->>'dnbr', '')::double precision) AS dnbr,
                COALESCE(bz.dnbr_mean, z.dnbr, NULLIF(bz.properties->>'dnbr_mean', '')::double precision) AS dnbr_mean,
                COALESCE(z.ndvi, NULLIF(bz.properties->>'ndvi', '')::double precision) AS ndvi,
                COALESCE(z.peat_depth_m, NULLIF(bz.properties->>'peat_depth_m', '')::double precision) AS peat_depth_m,
                COALESCE(z.canal_distance_m, NULLIF(bz.properties->>'canal_distance_m', '')::double precision) AS canal_distance_m,
                COALESCE(z.water_table_cm, NULLIF(bz.properties->>'water_table_cm', '')::double precision) AS water_table_cm,
                COALESCE(z.priority::text, bz.properties->>'priority',
                    CASE WHEN COALESCE(bz.severity_label, z.severity::text) IN ('Keparahan Tinggi', 'Keparahan Sedang-Tinggi')
                        THEN 'PRIORITY_1'
                        WHEN COALESCE(bz.severity_label, z.severity::text) = 'Keparahan Sedang-Rendah'
                        THEN 'PRIORITY_2' ELSE 'PRIORITY_3' END) AS priority,
                COALESCE(bz.severity_label, z.severity::text, bz.properties->>'severity_label',
                    bz.properties->>'severity', 'Keparahan Sedang-Rendah') AS severity,
                COALESCE(z.observed_at, NULLIF(bz.properties->>'observed_at', '')::date) AS observed_at,
                COALESCE(bz.model_confidence, z.model_confidence,
                    NULLIF(bz.properties->>'model_confidence', '')::double precision) AS model_confidence,
                COALESCE(z.origin, bz.properties->>'origin', 'gee_import') AS origin,
                COALESCE(z.event_id, bz.properties->>'event_id') AS event_id,
                COALESCE(z.elevation_m, NULLIF(bz.properties->>'elevation_m', '')::double precision) AS elevation_m,
                COALESCE(z.slope_deg, NULLIF(bz.properties->>'slope_deg', '')::double precision) AS slope_deg,
                COALESCE(z.rain_post_mm, NULLIF(bz.properties->>'rain_post_mm', '')::double precision) AS rain_post_mm,
                COALESCE(z.prediction_source, bz.properties->>'prediction_source') AS prediction_source,
                COALESCE(bz.last_run_id, z.model_run_id, NULLIF(bz.properties->>'model_run_id', '')::bigint) AS model_run_id,
                COALESCE(bz.last_run_id, z.model_run_id, NULLIF(bz.properties->>'model_run_id', '')::bigint) AS last_run_id,
                COALESCE(bz.pixel_count, z.pixel_count, NULLIF(bz.properties->>'pixel_count', '')::integer) AS pixel_count,
                COALESCE(z.class_share, bz.properties->'class_share') AS class_share,
                bz.ndvi_pre_mean, bz.ndvi_post_mean, bz.severity_class,
                bz.properties->'feature_means' AS feature_means,
                bz.properties->'class_probabilities' AS class_probabilities,
                bz.properties->'area_by_class_ha' AS area_by_class_ha
            FROM zones z
            FULL OUTER JOIN burn_zones bz ON bz.id = z.id
            WHERE COALESCE(z.event_id, bz.properties->>'event_id') = $1
            ORDER BY COALESCE(z.id, bz.id)
            "#,
        )
        .bind(event_id)
        .fetch_all(&self.pool)
        .await
        {
            Ok(rows) => rows,
            Err(err) if is_undefined_table(&err) => return Ok(vec![]),
            Err(err) => {
                tracing::error!(error = %err, "failed to get burn event zones");
                return Err(AppError::Internal);
            }
        };

        rows.iter().map(row_to_zone).collect()
    }

    async fn import_burn_events_file(
        &self,
        filename: String,
        data: &[u8],
        params: ImportParams,
    ) -> Result<i64, AppError> {
        let mut hasher = Sha256::new();
        hasher.update(data);
        let sha256_hash = format!("{:x}", hasher.finalize());

        let batch_row = sqlx::query(
            r#"
            INSERT INTO import_batches (filename, sha256, status, params)
            VALUES ($1, $2, 'running', $3)
            RETURNING id
            "#,
        )
        .bind(&filename)
        .bind(&sha256_hash)
        .bind(Json(&params))
        .fetch_one(&self.pool)
        .await
        .map_err(|err| {
            tracing::error!(error = %err, "failed to create import batch");
            AppError::Internal
        })?;

        let batch_id: i64 = batch_row.try_get("id").unwrap_or(0);

        let is_csv = filename.to_lowercase().ends_with(".csv");
        let mut rows_total = 0;
        let mut rows_ok = 0;
        let mut rows_rejected = 0;

        let min_ha = params.zone_min_ha.unwrap_or(20.0);
        let zones_mode = params.zones_mode.as_deref().unwrap_or("grid");

        if is_csv {
            let mut rdr = csv::Reader::from_reader(data);
            for result in rdr.deserialize() {
                rows_total += 1;
                let record: std::collections::HashMap<String, String> = match result {
                    Ok(rec) => rec,
                    Err(err) => {
                        rows_rejected += 1;
                        let _ = sqlx::query(
                            "INSERT INTO import_rejections (batch_id, row_index, reason, raw) VALUES ($1, $2, $3, $4)"
                        )
                        .bind(batch_id)
                        .bind(rows_total)
                        .bind(format!("CSV parse error: {err}"))
                        .bind(Json(json!({"raw": format!("{:?}", err)})))
                        .execute(&self.pool)
                        .await;
                        continue;
                    }
                };

                let yr_val = record
                    .get("yr")
                    .and_then(|v| v.parse::<i16>().ok())
                    .unwrap_or(2023);
                let start_date = record
                    .get("tgl_awal")
                    .and_then(|v| NaiveDate::parse_from_str(v, "%Y-%m-%d").ok());
                let end_date = record
                    .get("tgl_akhir")
                    .and_then(|v| NaiveDate::parse_from_str(v, "%Y-%m-%d").ok());
                let lon = record
                    .get("lon")
                    .and_then(|v| v.parse::<f64>().ok())
                    .unwrap_or(114.0);
                let lat = record
                    .get("lat")
                    .and_then(|v| v.parse::<f64>().ok())
                    .unwrap_or(-2.3);

                if lon < 0.0 {
                    rows_rejected += 1;
                    let _ = sqlx::query(
                        "INSERT INTO import_rejections (batch_id, row_index, reason, raw) VALUES ($1, $2, $3, $4)"
                    )
                    .bind(batch_id)
                    .bind(rows_total)
                    .bind("kemungkinan tanda bujur terbalik (bujur negatif)")
                    .bind(Json(json!(record)))
                    .execute(&self.pool)
                    .await;
                    continue;
                }
                if !(94.0..=142.0).contains(&lon) || !(-12.0..=7.0).contains(&lat) {
                    rows_rejected += 1;
                    let _ = sqlx::query(
                        "INSERT INTO import_rejections (batch_id, row_index, reason, raw) VALUES ($1, $2, $3, $4)"
                    )
                    .bind(batch_id)
                    .bind(rows_total)
                    .bind("koordinat di luar bounding box Indonesia")
                    .bind(Json(json!(record)))
                    .execute(&self.pool)
                    .await;
                    continue;
                }

                let area_ha_csv = record
                    .get("area_ha")
                    .and_then(|v| v.parse::<f64>().ok())
                    .filter(|&v| v > 0.0)
                    .unwrap_or(314.16);
                let radius_m = (area_ha_csv * 10000.0 / std::f64::consts::PI)
                    .sqrt()
                    .max(100.0);

                let event_id = format!("EVT-{yr_val}-{:.8}-{rows_total:03}", sha256_hash);

                let res = sqlx::query(
                    r#"
                    INSERT INTO burn_events (id, geom, centroid, area_ha, fire_start, fire_end, year, batch_id)
                    VALUES ($1, ST_Buffer(ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography, $4)::geometry,
                            ST_SetSRID(ST_MakePoint($2, $3), 4326), $5, $6, $7, $8, $9)
                    ON CONFLICT (id) DO UPDATE SET
                        geom = EXCLUDED.geom,
                        area_ha = EXCLUDED.area_ha,
                        fire_start = EXCLUDED.fire_start,
                        fire_end = EXCLUDED.fire_end,
                        updated_at = NOW()
                    RETURNING id
                    "#,
                )
                .bind(&event_id)
                .bind(lon)
                .bind(lat)
                .bind(radius_m)
                .bind(area_ha_csv)
                .bind(start_date)
                .bind(end_date)
                .bind(yr_val)
                .bind(batch_id)
                .fetch_optional(&self.pool)
                .await;

                if let Ok(Some(_)) = res {
                    rows_ok += 1;
                    let _ = sqlx::query("DELETE FROM zones WHERE event_id = $1")
                        .bind(&event_id)
                        .execute(&self.pool)
                        .await;
                    let _ = sqlx::query(
                        r#"
                        INSERT INTO zones (id, name, geom, geometry_geojson, area_ha, origin, event_id)
                        SELECT
                            $1 || '-001',
                            'Zona Kejadian ' || $1,
                            geom,
                            ST_AsGeoJSON(geom)::jsonb,
                            area_ha,
                            'gee_import',
                            $1
                        FROM burn_events WHERE id = $1
                        ON CONFLICT (id) DO UPDATE SET
                            geom = EXCLUDED.geom,
                            geometry_geojson = EXCLUDED.geometry_geojson,
                            area_ha = EXCLUDED.area_ha,
                            updated_at = NOW()
                        "#,
                    )
                    .bind(&event_id)
                    .execute(&self.pool)
                    .await;
                } else {
                    rows_rejected += 1;
                }
            }
        } else {
            let s = match String::from_utf8(data.to_vec()) {
                Ok(s) => s,
                Err(err) => {
                    let _ =
                        sqlx::query("UPDATE import_batches SET status = 'failed' WHERE id = $1")
                            .bind(batch_id)
                            .execute(&self.pool)
                            .await;
                    return Err(AppError::InvalidRequest(format!("Invalid UTF-8: {err}")));
                }
            };
            let geojson_val: geojson::GeoJson = match s.parse() {
                Ok(g) => g,
                Err(err) => {
                    let _ =
                        sqlx::query("UPDATE import_batches SET status = 'failed' WHERE id = $1")
                            .bind(batch_id)
                            .execute(&self.pool)
                            .await;
                    return Err(AppError::InvalidRequest(format!("Invalid GeoJSON: {err}")));
                }
            };

            let features = match geojson_val {
                geojson::GeoJson::FeatureCollection(fc) => fc.features,
                geojson::GeoJson::Feature(f) => vec![f],
                _ => vec![],
            };

            for feature in features {
                rows_total += 1;
                let props = match &feature.properties {
                    Some(p) => p,
                    None => {
                        rows_rejected += 1;
                        continue;
                    }
                };
                let geom = match &feature.geometry {
                    Some(g) => g,
                    None => {
                        rows_rejected += 1;
                        continue;
                    }
                };

                let yr = props
                    .get("yr")
                    .and_then(|v| v.as_i64())
                    .map(|v| v as i16)
                    .unwrap_or(2023);
                let start_str = props.get("tgl_awal").and_then(|v| v.as_str());
                let end_str = props.get("tgl_akhir").and_then(|v| v.as_str());
                let start_date =
                    start_str.and_then(|s| NaiveDate::parse_from_str(s, "%Y-%m-%d").ok());
                let end_date = end_str.and_then(|s| NaiveDate::parse_from_str(s, "%Y-%m-%d").ok());

                if let (Some(s), Some(e)) = (start_date, end_date) {
                    if s > e {
                        rows_rejected += 1;
                        let _ = sqlx::query(
                            "INSERT INTO import_rejections (batch_id, row_index, reason, raw) VALUES ($1, $2, $3, $4)"
                        )
                        .bind(batch_id)
                        .bind(rows_total)
                        .bind("tgl_awal lebih besar dari tgl_akhir")
                        .bind(Json(json!(props)))
                        .execute(&self.pool)
                        .await;
                        continue;
                    }
                }

                let geom_str = match serde_json::to_string(geom) {
                    Ok(s) => s,
                    Err(_) => {
                        rows_rejected += 1;
                        continue;
                    }
                };

                let event_id = format!("EVT-{yr}-{:.8}-{rows_total:03}", sha256_hash);

                let insert_res = sqlx::query(
                    r#"
                    WITH ins AS (
                        INSERT INTO burn_events (id, geom, centroid, area_ha, fire_start, fire_end, year, batch_id)
                        VALUES (
                            $1,
                            ST_CollectionExtract(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON($2), 4326)), 3),
                            ST_Centroid(ST_SetSRID(ST_GeomFromGeoJSON($2), 4326)),
                            ST_Area(ST_SetSRID(ST_GeomFromGeoJSON($2), 4326)::geography) / 10000.0,
                            $3, $4, $5, $6
                        )
                        ON CONFLICT (id) DO UPDATE SET
                            geom = ST_CollectionExtract(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON($2), 4326)), 3),
                            centroid = ST_Centroid(ST_SetSRID(ST_GeomFromGeoJSON($2), 4326)),
                            area_ha = ST_Area(ST_SetSRID(ST_GeomFromGeoJSON($2), 4326)::geography) / 10000.0,
                            fire_start = $3, fire_end = $4, year = $5, updated_at = NOW()
                        RETURNING id
                    )
                    SELECT id FROM ins
                    "#,
                )
                .bind(&event_id)
                .bind(&geom_str)
                .bind(start_date)
                .bind(end_date)
                .bind(yr)
                .bind(batch_id)
                .fetch_optional(&self.pool)
                .await;

                match insert_res {
                    Ok(Some(_)) => {
                        rows_ok += 1;
                        let _ = sqlx::query("DELETE FROM zones WHERE event_id = $1")
                            .bind(&event_id)
                            .execute(&self.pool)
                            .await;

                        if zones_mode == "event" {
                            let _ = sqlx::query(
                                r#"
                                INSERT INTO zones (id, name, geom, geometry_geojson, area_ha, origin, event_id)
                                SELECT
                                    $1 || '-001',
                                    'Zona Kejadian ' || $1,
                                    geom,
                                    ST_AsGeoJSON(geom)::jsonb,
                                    area_ha,
                                    'gee_import',
                                    $1
                                FROM burn_events WHERE id = $1
                                ON CONFLICT (id) DO UPDATE SET
                                    geom = EXCLUDED.geom,
                                    geometry_geojson = EXCLUDED.geometry_geojson,
                                    area_ha = EXCLUDED.area_ha,
                                    updated_at = NOW()
                                "#,
                            )
                            .bind(&event_id)
                            .execute(&self.pool)
                            .await;
                        } else {
                            let cell_size = 0.015;
                            let _ = sqlx::query(
                                r#"
                                WITH clipped AS (
                                    SELECT (ST_Dump(ST_Intersection(e.geom, g.geom))).geom AS geom
                                    FROM burn_events e
                                    CROSS JOIN LATERAL ST_SquareGrid($1, e.geom) g
                                    WHERE e.id = $2
                                ),
                                valid_cells AS (
                                    SELECT ST_CollectionExtract(ST_MakeValid(geom), 3) AS geom
                                    FROM clipped
                                    WHERE ST_GeometryType(geom) IN ('ST_Polygon', 'ST_MultiPolygon')
                                      AND (ST_Area(geom::geography) / 10000.0) >= $3
                                )
                                INSERT INTO zones (id, name, geom, geometry_geojson, area_ha, origin, event_id)
                                SELECT
                                    $2 || '-' || LPAD(row_number() OVER ()::text, 3, '0'),
                                    'Zona ' || $2 || '-' || LPAD(row_number() OVER ()::text, 3, '0'),
                                    geom,
                                    ST_AsGeoJSON(geom)::jsonb,
                                    ST_Area(geom::geography) / 10000.0,
                                    'gee_import',
                                    $2
                                FROM valid_cells
                                ON CONFLICT (id) DO UPDATE SET
                                    geom = EXCLUDED.geom,
                                    geometry_geojson = EXCLUDED.geometry_geojson,
                                    area_ha = EXCLUDED.area_ha,
                                    updated_at = NOW()
                                "#,
                            )
                            .bind(cell_size)
                            .bind(&event_id)
                            .bind(min_ha)
                            .execute(&self.pool)
                            .await;
                        }
                    }
                    Ok(None) => {
                        rows_rejected += 1;
                    }
                    Err(err) => {
                        rows_rejected += 1;
                        let _ = sqlx::query(
                            "INSERT INTO import_rejections (batch_id, row_index, reason, raw) VALUES ($1, $2, $3, $4)"
                        )
                        .bind(batch_id)
                        .bind(rows_total)
                        .bind(format!("Database error: {err}"))
                        .bind(Json(json!(props)))
                        .execute(&self.pool)
                        .await;
                    }
                }
            }
        }

        let final_status = if rows_ok > 0 { "done" } else { "failed" };
        let _ = sqlx::query(
            "UPDATE import_batches SET status = $1, rows_total = $2, rows_ok = $3, rows_rejected = $4 WHERE id = $5",
        )
        .bind(final_status)
        .bind(rows_total)
        .bind(rows_ok)
        .bind(rows_rejected)
        .bind(batch_id)
        .execute(&self.pool)
        .await;

        Ok(batch_id)
    }

    async fn get_import_batch(&self, batch_id: i64) -> Result<Option<ImportBatchStatus>, AppError> {
        let row = match sqlx::query(
            "SELECT id, filename, sha256, uploaded_at, status, rows_total, rows_ok, rows_rejected, params FROM import_batches WHERE id = $1",
        )
        .bind(batch_id)
        .fetch_optional(&self.pool)
        .await
        {
            Ok(row) => row,
            Err(err) if is_undefined_table(&err) => return Ok(None),
            Err(err) => {
                tracing::error!(error = %err, "failed to get import batch");
                return Err(AppError::Internal);
            }
        };

        let Some(r) = row else {
            return Ok(None);
        };
        let params_json: Json<Value> = r.try_get("params").unwrap_or_else(|_| Json(json!({})));

        Ok(Some(ImportBatchStatus {
            id: r.try_get("id").unwrap_or(0),
            filename: r.try_get("filename").unwrap_or_default(),
            sha256: r.try_get("sha256").unwrap_or_default(),
            uploaded_at: r.try_get("uploaded_at").unwrap_or_else(|_| Utc::now()),
            status: r.try_get("status").unwrap_or_default(),
            rows_total: r.try_get("rows_total").unwrap_or(0),
            rows_ok: r.try_get("rows_ok").unwrap_or(0),
            rows_rejected: r.try_get("rows_rejected").unwrap_or(0),
            params: params_json.0,
        }))
    }
}

pub fn empty_model_metadata_response() -> Value {
    json!({
        "model": "Random Forest",
        "status": "not_available",
        "label_source": null,
        "accuracy_percent": null,
        "macro_f1_percent": null,
        "validation": null,
        "training_target": null,
        "metric_note": null,
        "confidence_score": null,
        "class_labels": [
            "Tidak Terbakar",
            "Keparahan Rendah",
            "Keparahan Sedang-Rendah",
            "Keparahan Sedang-Tinggi",
            "Keparahan Tinggi"
        ],
        "confusion_matrix": null,
        "feature_importance": [],
        "warnings": ["Data model belum tersedia atau tabel model_runs kosong."]
    })
}
