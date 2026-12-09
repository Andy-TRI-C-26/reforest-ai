use std::sync::Arc;

use axum::{
    extract::{Path, Query, State},
    Json,
};
use geojson::{Feature, FeatureCollection};
use serde::Serialize;

use crate::{
    error::AppError,
    models::{Zone, ZoneFilter},
    repository::ZoneRepository,
};

#[derive(Serialize)]
struct ZoneFeatureProperties {
    id: String,
    name: String,
    area_ha: f64,
    nbr_pre: Option<f64>,
    nbr_post: Option<f64>,
    dnbr: Option<f64>,
    ndvi: Option<f64>,
    peat_depth_m: Option<f64>,
    canal_distance_m: Option<f64>,
    water_table_cm: Option<f64>,
    severity: crate::models::Severity,
    priority: crate::models::RestorationPriority,
    observed_at: Option<chrono::NaiveDate>,
    model_confidence: Option<f64>,
    severity_label: String,
    severity_color: String,
    priority_label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    predicted_severity: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pixel_count: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    prediction_source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    model_run_id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    class_share: Option<Vec<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    origin: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    event_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    elevation_m: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    slope_deg: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rain_post_mm: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    dnbr_mean: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ndvi_pre_mean: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ndvi_post_mean: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    soil_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    soil_wrb_class: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    soil_ph: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    soil_soc_g_kg: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    soil_clay_pct: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    soil_sand_pct: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    soil_source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    severity_class: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    feature_means: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    class_probabilities: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    area_by_class_ha: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_run_id: Option<i64>,
}

pub async fn list_zones(
    State(repo): State<Arc<dyn ZoneRepository>>,
    Query(filter): Query<ZoneFilter>,
) -> Result<Json<FeatureCollection>, AppError> {
    let features = repo
        .list_zones_filtered(&filter)
        .await?
        .into_iter()
        .map(feature)
        .collect();
    Ok(Json(FeatureCollection {
        bbox: None,
        features,
        foreign_members: None,
    }))
}

pub async fn get_zone(
    Path(zone_id): Path<String>,
    State(repo): State<Arc<dyn ZoneRepository>>,
) -> Result<Json<Zone>, AppError> {
    repo.get_zone(&zone_id)
        .await?
        .map(Json)
        .ok_or(AppError::ZoneNotFound)
}

pub(crate) fn feature(zone: Zone) -> Feature {
    let severity_label = match &zone.severity {
        crate::models::Severity::Unburned => "Tidak Terbakar",
        crate::models::Severity::Low => "Keparahan Rendah",
        crate::models::Severity::ModerateLow => "Keparahan Sedang-Rendah",
        crate::models::Severity::ModerateHigh => "Keparahan Sedang-Tinggi",
        crate::models::Severity::High => "Keparahan Tinggi",
    }
    .to_owned();
    let severity_color = match &zone.severity {
        crate::models::Severity::Unburned => "#2dd4bf",
        crate::models::Severity::Low => "#55b5a1",
        crate::models::Severity::ModerateLow => "#eab308",
        crate::models::Severity::ModerateHigh => "#f97316",
        crate::models::Severity::High => "#ef4444",
    }
    .to_owned();
    let priority_label = match &zone.priority {
        crate::models::RestorationPriority::Priority1 => "Prioritas 1 - Kritis",
        crate::models::RestorationPriority::Priority2 => "Prioritas 2 - Sedang",
        crate::models::RestorationPriority::Priority3 => "Prioritas 3 - Alami",
    }
    .to_owned();
    let properties = serde_json::to_value(ZoneFeatureProperties {
        id: zone.id,
        name: zone.name,
        area_ha: zone.area_ha,
        nbr_pre: zone.nbr_pre,
        nbr_post: zone.nbr_post,
        dnbr: zone.dnbr,
        ndvi: zone.ndvi,
        peat_depth_m: zone.peat_depth_m,
        canal_distance_m: zone.canal_distance_m,
        water_table_cm: zone.water_table_cm,
        severity: zone.severity,
        priority: zone.priority,
        observed_at: zone.observed_at,
        model_confidence: zone.model_confidence,
        severity_label,
        severity_color,
        priority_label,
        predicted_severity: zone.predicted_severity,
        pixel_count: zone.pixel_count,
        prediction_source: zone.prediction_source,
        model_run_id: zone.model_run_id,
        class_share: zone.class_share,
        origin: zone.origin,
        event_id: zone.event_id,
        elevation_m: zone.elevation_m,
        slope_deg: zone.slope_deg,
        rain_post_mm: zone.rain_post_mm,
        dnbr_mean: zone.dnbr_mean,
        ndvi_pre_mean: zone.ndvi_pre_mean,
        ndvi_post_mean: zone.ndvi_post_mean,
        severity_class: zone.severity_class,
        feature_means: zone.feature_means,
        class_probabilities: zone.class_probabilities,
        area_by_class_ha: zone.area_by_class_ha,
        last_run_id: zone.last_run_id,
        soil_type: zone.soil_type,
        soil_wrb_class: zone.soil_wrb_class,
        soil_ph: zone.soil_ph,
        soil_soc_g_kg: zone.soil_soc_g_kg,
        soil_clay_pct: zone.soil_clay_pct,
        soil_sand_pct: zone.soil_sand_pct,
        soil_source: zone.soil_source,
    })
    .expect("zone properties serialize");
    Feature {
        bbox: None,
        geometry: Some(zone.geometry),
        id: None,
        properties: properties.as_object().cloned(),
        foreign_members: None,
    }
}
