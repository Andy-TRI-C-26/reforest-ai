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

const CONTRIBUTIONS_JSON: &str = include_str!("../../data/contributions.json");

#[derive(Clone)]
pub struct PostgresZoneRepository {
    pool: PgPool,
    contributions: Value,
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
            ALTER TABLE zones ADD COLUMN IF NOT EXISTS origin TEXT NOT NULL DEFAULT 'seed_demo';
            ALTER TABLE zones ADD COLUMN IF NOT EXISTS event_id TEXT;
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
            "#,
        )
        .execute(&pool)
        .await?;

        let contributions: Value = serde_json::from_str(CONTRIBUTIONS_JSON).unwrap_or_default();
        Ok(Self {
            pool,
            contributions,
        })
    }

    pub fn from_pool(pool: PgPool) -> Self {
        let contributions = serde_json::from_str(CONTRIBUTIONS_JSON).unwrap_or_default();
        Self {
            pool,
            contributions,
        }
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
            id,
            name,
            COALESCE(
                CASE WHEN $1::double precision IS NOT NULL THEN ST_AsGeoJSON(ST_SimplifyPreserveTopology(geom, $1))::json
                     ELSE ST_AsGeoJSON(geom)::json
                END
            ) AS geometry,
            area_ha,
            nbr_pre, nbr_post, dnbr, ndvi,
            peat_depth_m, canal_distance_m, water_table_cm,
            priority, severity, observed_at, model_confidence,
            origin, event_id
        FROM zones
        WHERE ($2::text IS NULL OR origin = $2)
          AND ($3::text IS NULL OR event_id = $3)
          AND ($4::integer IS NULL OR EXTRACT(YEAR FROM observed_at) = $4)
          AND ($5::text IS NULL OR ST_Intersects(geom, ST_MakeEnvelope($6, $7, $8, $9, 4326)))
        ORDER BY id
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
            id,
            name,
            ST_AsGeoJSON(geom)::json AS geometry,
            area_ha,
            nbr_pre, nbr_post, dnbr, ndvi,
            peat_depth_m, canal_distance_m, water_table_cm,
            priority, severity, observed_at, model_confidence,
            origin, event_id
        FROM zones
        WHERE id = $1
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

        Ok(metadata)
    }

    async fn get_contributions(&self) -> Result<Value, AppError> {
        Ok(self.contributions.clone())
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
                id, name, ST_AsGeoJSON(geom)::json AS geometry, area_ha,
                nbr_pre, nbr_post, dnbr, ndvi, peat_depth_m, canal_distance_m,
                water_table_cm, priority, severity, observed_at, model_confidence,
                origin, event_id
            FROM zones
            WHERE event_id = $1
            ORDER BY id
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

                let event_id = format!("EVT-{yr_val}-{:.8}", sha256_hash);

                let res = sqlx::query(
                    r#"
                    INSERT INTO burn_events (id, geom, centroid, area_ha, fire_start, fire_end, year, batch_id)
                    VALUES ($1, ST_Buffer(ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography, 1000)::geometry,
                            ST_SetSRID(ST_MakePoint($2, $3), 4326), 314.16, $4, $5, $6, $7)
                    ON CONFLICT (id) DO UPDATE SET
                        fire_start = EXCLUDED.fire_start,
                        fire_end = EXCLUDED.fire_end,
                        updated_at = NOW()
                    RETURNING id
                    "#,
                )
                .bind(&event_id)
                .bind(lon)
                .bind(lat)
                .bind(start_date)
                .bind(end_date)
                .bind(yr_val)
                .bind(batch_id)
                .fetch_optional(&self.pool)
                .await;

                if res.is_ok() {
                    rows_ok += 1;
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

                let event_id = format!("EVT-{yr}-{:.8}", sha256_hash);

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
