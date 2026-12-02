use std::sync::Arc;

use axum::{
    extract::{Multipart, Path, State},
    Json,
};
use serde_json::{json, Value};

use crate::{error::AppError, models::ImportParams, repository::ZoneRepository};

pub async fn list_burn_events(
    State(repo): State<Arc<dyn ZoneRepository>>,
) -> Result<Json<Value>, AppError> {
    let events = repo.list_burn_events().await?;
    Ok(Json(json!(events)))
}

pub async fn get_burn_event(
    Path(event_id): Path<String>,
    State(repo): State<Arc<dyn ZoneRepository>>,
) -> Result<Json<Value>, AppError> {
    let event = repo
        .get_burn_event(&event_id)
        .await?
        .ok_or(AppError::ZoneNotFound)?;
    Ok(Json(json!(event)))
}

pub async fn get_burn_event_zones(
    Path(event_id): Path<String>,
    State(repo): State<Arc<dyn ZoneRepository>>,
) -> Result<Json<Value>, AppError> {
    let zones = repo.get_burn_event_zones(&event_id).await?;
    let features: Vec<_> = zones
        .into_iter()
        .map(|z| {
            serde_json::json!({
                "type": "Feature",
                "geometry": z.geometry,
                "properties": {
                    "id": z.id,
                    "name": z.name,
                    "area_ha": z.area_ha,
                    "event_id": z.event_id,
                }
            })
        })
        .collect();

    Ok(Json(json!({
        "type": "FeatureCollection",
        "features": features
    })))
}

pub async fn import_burn_events(
    State(repo): State<Arc<dyn ZoneRepository>>,
    mut multipart: Multipart,
) -> Result<Json<Value>, AppError> {
    let mut filename = "upload.geojson".to_owned();
    let mut data = Vec::new();
    let mut params = ImportParams::default();

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|err| AppError::InvalidRequest(format!("Gagal membaca multipart field: {err}")))?
    {
        let name = field.name().unwrap_or_default().to_owned();
        if name == "file" {
            if let Some(fname) = field.file_name() {
                filename = fname.to_owned();
            }
            data = field
                .bytes()
                .await
                .map_err(|err| {
                    AppError::InvalidRequest(format!("Gagal membaca file upload: {err}"))
                })?
                .to_vec();
        } else if name == "zone_target_ha" {
            if let Ok(text) = field.text().await {
                if let Ok(val) = text.parse::<f64>() {
                    params.zone_target_ha = Some(val);
                }
            }
        } else if name == "zone_min_ha" {
            if let Ok(text) = field.text().await {
                if let Ok(val) = text.parse::<f64>() {
                    params.zone_min_ha = Some(val);
                }
            }
        } else if name == "zone_max_per_event" {
            if let Ok(text) = field.text().await {
                if let Ok(val) = text.parse::<i32>() {
                    params.zone_max_per_event = Some(val);
                }
            }
        } else if name == "zones_mode" {
            if let Ok(text) = field.text().await {
                params.zones_mode = Some(text);
            }
        }
    }

    if data.is_empty() {
        return Err(AppError::InvalidRequest("File upload kosong".to_owned()));
    }

    let batch_id = repo
        .import_burn_events_file(filename, &data, params)
        .await?;

    Ok(Json(json!({
        "batch_id": batch_id,
        "status": "pending",
        "message": "Impor kejadian kebakaran sedang diproses"
    })))
}

pub async fn get_import_batch(
    Path(batch_id): Path<i64>,
    State(repo): State<Arc<dyn ZoneRepository>>,
) -> Result<Json<Value>, AppError> {
    let batch = repo
        .get_import_batch(batch_id)
        .await?
        .ok_or(AppError::ZoneNotFound)?;
    Ok(Json(json!(batch)))
}
