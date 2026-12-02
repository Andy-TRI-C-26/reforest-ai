pub mod mock;
pub mod postgres;

use async_trait::async_trait;
use chrono::NaiveDate;
use geojson::Geometry;
use serde_json::{Map, Value};

use crate::{
    error::AppError,
    models::{
        BurnEventDetail, BurnEventSummary, ImportBatchStatus, ImportParams, RestorationPriority,
        Severity, Zone, ZoneFilter,
    },
};

#[async_trait]
pub trait ZoneRepository: Send + Sync {
    async fn list_zones(&self) -> Result<Vec<Zone>, AppError> {
        self.list_zones_filtered(&ZoneFilter::default()).await
    }
    async fn list_zones_filtered(&self, filter: &ZoneFilter) -> Result<Vec<Zone>, AppError>;
    async fn get_zone(&self, zone_id: &str) -> Result<Option<Zone>, AppError>;
    async fn get_model_metadata(&self) -> Result<Value, AppError>;
    async fn get_contributions(&self) -> Result<Value, AppError>;
    async fn list_burn_events(&self) -> Result<Vec<BurnEventSummary>, AppError>;
    async fn get_burn_event(&self, event_id: &str) -> Result<Option<BurnEventDetail>, AppError>;
    async fn get_burn_event_zones(&self, event_id: &str) -> Result<Vec<Zone>, AppError>;
    async fn import_burn_events_file(
        &self,
        filename: String,
        data: &[u8],
        params: ImportParams,
    ) -> Result<i64, AppError>;
    async fn get_import_batch(&self, batch_id: i64) -> Result<Option<ImportBatchStatus>, AppError>;
}

pub use mock::MockZoneRepository;
pub use postgres::PostgresZoneRepository;

pub(crate) fn parse_zone_parts(
    id: String,
    geometry: Geometry,
    properties: &Map<String, Value>,
    area_ha_fallback: Option<f64>,
    default_observed_at: Option<NaiveDate>,
) -> Result<Zone, String> {
    let opt_f64 = |key: &str| -> Result<Option<f64>, String> {
        match properties.get(key) {
            None | Some(Value::Null) => Ok(None),
            Some(value) => value
                .as_f64()
                .map(Some)
                .ok_or_else(|| format!("Properti zona '{key}' harus berupa angka")),
        }
    };
    let opt_str = |key: &str| -> Result<Option<String>, String> {
        match properties.get(key) {
            None | Some(Value::Null) => Ok(None),
            Some(value) => value
                .as_str()
                .map(|s| Some(s.to_owned()))
                .ok_or_else(|| format!("Properti zona '{key}' harus berupa teks")),
        }
    };

    let name = opt_str("name")?.unwrap_or_else(|| id.clone());
    let area_ha = opt_f64("area_ha")?
        .or(area_ha_fallback)
        .ok_or_else(|| format!("Properti zona 'area_ha' tidak ditemukan untuk '{id}'"))?;

    let nbr_pre = opt_f64("nbr_pre")?;
    let nbr_post = opt_f64("nbr_post")?;
    let dnbr = opt_f64("dnbr")?;
    let ndvi = opt_f64("ndvi")?;
    let peat_depth_m = opt_f64("peat_depth_m")?;
    let canal_distance_m = opt_f64("canal_distance_m")?;
    let water_table_cm = opt_f64("water_table_cm")?;
    let model_confidence = opt_f64("model_confidence")?;

    let predicted_severity = opt_str("predicted_severity")?;
    let severity_label = opt_str("severity")?;

    let severity = if let Some(ref label) = predicted_severity {
        serde_json::from_value(Value::String(label.clone()))
            .map_err(|error| format!("Prediksi severity zona tidak valid: {error}"))?
    } else if let Some(ref label) = severity_label {
        serde_json::from_value(Value::String(label.clone()))
            .map_err(|error| format!("Severity zona tidak valid: {error}"))?
    } else if let Some(dnbr_val) = dnbr {
        crate::services::severity::severity(dnbr_val)
    } else {
        Severity::ModerateLow
    };

    let priority = match &severity {
        Severity::High | Severity::ModerateHigh => RestorationPriority::Priority1,
        Severity::ModerateLow => RestorationPriority::Priority2,
        Severity::Unburned | Severity::Low => RestorationPriority::Priority3,
    };

    let observed_at = match opt_str("observed_at")? {
        Some(raw) => Some(
            NaiveDate::parse_from_str(&raw, "%Y-%m-%d")
                .map_err(|error| format!("Tanggal observasi zona tidak valid: {error}"))?,
        ),
        None => default_observed_at,
    };

    let pixel_count = match properties.get("pixel_count") {
        None | Some(Value::Null) => None,
        Some(value) => Some(
            value
                .as_i64()
                .ok_or_else(|| "Properti zona 'pixel_count' harus berupa integer".to_owned())?,
        ),
    };
    let prediction_source = opt_str("prediction_source")?;
    let model_run_id = match properties.get("model_run_id") {
        None | Some(Value::Null) => None,
        Some(value) => Some(
            value
                .as_i64()
                .ok_or_else(|| "Properti zona 'model_run_id' harus berupa integer".to_owned())?,
        ),
    };
    let class_share = match properties.get("class_share") {
        None | Some(Value::Null) => None,
        Some(Value::Array(items)) => {
            let mut shares = Vec::with_capacity(items.len());
            for item in items {
                shares.push(
                    item.as_f64()
                        .ok_or_else(|| "Elemen 'class_share' harus berupa angka".to_owned())?,
                );
            }
            Some(shares)
        }
        Some(_) => return Err("Properti zona 'class_share' harus berupa array angka".into()),
    };

    let origin = opt_str("origin")?;
    let event_id = opt_str("event_id")?;

    let zone = Zone {
        id,
        name,
        geometry,
        area_ha,
        nbr_pre,
        nbr_post,
        dnbr,
        ndvi,
        peat_depth_m,
        canal_distance_m,
        water_table_cm,
        priority,
        severity,
        observed_at,
        model_confidence,
        predicted_severity,
        pixel_count,
        prediction_source,
        model_run_id,
        class_share,
        origin,
        event_id,
    };
    zone.validate()
        .map_err(|error| format!("Data zona '{}' tidak valid: {error}", zone.id))?;
    Ok(zone)
}
