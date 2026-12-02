use async_trait::async_trait;
use chrono::{DateTime, NaiveDate, Utc};
use geojson::Geometry;
use serde_json::{json, Value};
use sqlx::{postgres::PgPoolOptions, types::Json, PgPool, Row};

use crate::{
    error::AppError,
    models::Zone,
    repository::{parse_zone_parts, ZoneRepository},
};

const LIST_ZONES_SQL: &str = r#"
SELECT
    id,
    ST_AsGeoJSON(geom)::json AS geometry,
    properties,
    COALESCE(
        NULLIF(properties->>'area_ha', '')::double precision,
        NULLIF(ST_Area(geom::geography) / 10000.0, 0.0)
    ) AS area_ha,
    updated_at::date AS updated_date
FROM burn_zones
ORDER BY id
"#;

const GET_ZONE_SQL: &str = r#"
SELECT
    id,
    ST_AsGeoJSON(geom)::json AS geometry,
    properties,
    COALESCE(
        NULLIF(properties->>'area_ha', '')::double precision,
        NULLIF(ST_Area(geom::geography) / 10000.0, 0.0)
    ) AS area_ha,
    updated_at::date AS updated_date
FROM burn_zones
WHERE id = $1
"#;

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
        tracing::error!(error = %err, "failed to read burn_zones.id");
        AppError::Internal
    })?;
    let geometry_json: Json<Value> = row.try_get("geometry").map_err(|err| {
        tracing::error!(zone_id = %id, error = %err, "failed to read burn_zones.geom");
        AppError::Internal
    })?;
    let geometry: Geometry = serde_json::from_value(geometry_json.0).map_err(|err| {
        tracing::error!(zone_id = %id, error = %err, "invalid GeoJSON geometry in burn_zones");
        AppError::InvalidZoneData(format!("geometri zona '{id}' tidak valid"))
    })?;
    let properties_json: Json<Value> = row.try_get("properties").map_err(|err| {
        tracing::error!(zone_id = %id, error = %err, "failed to read burn_zones.properties");
        AppError::Internal
    })?;
    let properties = properties_json.0.as_object().ok_or_else(|| {
        AppError::InvalidZoneData(format!("properties zona '{id}' harus berupa objek JSON"))
    })?;
    let area_ha: Option<f64> = row.try_get("area_ha").map_err(|err| {
        tracing::error!(zone_id = %id, error = %err, "failed to read burn_zones area_ha");
        AppError::Internal
    })?;

    parse_zone_parts(
        id,
        geometry,
        properties,
        area_ha,
        Some(NaiveDate::from_ymd_opt(2026, 11, 23).unwrap()),
    )
    .map_err(AppError::InvalidZoneData)
}

#[async_trait]
impl ZoneRepository for PostgresZoneRepository {
    async fn list_zones(&self) -> Result<Vec<Zone>, AppError> {
        let rows = match sqlx::query(LIST_ZONES_SQL).fetch_all(&self.pool).await {
            Ok(rows) => rows,
            Err(err) if is_undefined_table(&err) => {
                tracing::warn!("tabel burn_zones belum tersedia; mengembalikan daftar kosong");
                return Ok(vec![]);
            }
            Err(err) => {
                tracing::error!(error = %err, "query daftar zona gagal");
                return Err(AppError::Internal);
            }
        };

        rows.iter().map(row_to_zone).collect()
    }

    async fn get_zone(&self, zone_id: &str) -> Result<Option<Zone>, AppError> {
        let row = match sqlx::query(GET_ZONE_SQL)
            .bind(zone_id)
            .fetch_optional(&self.pool)
            .await
        {
            Ok(row) => row,
            Err(err) if is_undefined_table(&err) => {
                tracing::warn!("tabel burn_zones belum tersedia; mengembalikan 404 untuk zona");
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
