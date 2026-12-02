use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};

#[derive(Default, Clone, Debug, Serialize, Deserialize)]
pub struct ZoneFilter {
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    pub bbox: Option<(f64, f64, f64, f64)>, // min_lon, min_lat, max_lon, max_lat
    pub event_id: Option<String>,
    pub origin: Option<String>,
    pub year: Option<i32>,
    pub simplify: Option<f64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BurnEventSummary {
    pub id: String,
    pub area_ha: f64,
    pub fire_start: Option<NaiveDate>,
    pub fire_end: Option<NaiveDate>,
    pub year: Option<i16>,
    pub source: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BurnEventDetail {
    pub id: String,
    pub geometry: geojson::Geometry,
    pub area_ha: f64,
    pub fire_start: Option<NaiveDate>,
    pub fire_end: Option<NaiveDate>,
    pub year: Option<i16>,
    pub source: String,
    pub batch_id: Option<i64>,
    pub created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ImportBatchStatus {
    pub id: i64,
    pub filename: String,
    pub sha256: String,
    pub uploaded_at: DateTime<Utc>,
    pub status: String,
    pub rows_total: i32,
    pub rows_ok: i32,
    pub rows_rejected: i32,
    pub params: serde_json::Value,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ImportParams {
    pub zone_target_ha: Option<f64>,
    pub zone_min_ha: Option<f64>,
    pub zone_max_per_event: Option<i32>,
    pub zones_mode: Option<String>, // 'grid' or 'event'
}

impl Default for ImportParams {
    fn default() -> Self {
        Self {
            zone_target_ha: Some(250.0),
            zone_min_ha: Some(20.0),
            zone_max_per_event: Some(200),
            zones_mode: Some("grid".to_owned()),
        }
    }
}
