use std::sync::Arc;

use axum::{
    extract::{Path, Query, State},
    Json,
};
use chrono::NaiveDate;
use serde::Deserialize;

use crate::{error::AppError, repository::ZoneRepository};

#[derive(Debug, Deserialize)]
pub struct HotspotsQuery {
    start: Option<NaiveDate>,
    end: Option<NaiveDate>,
    limit: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct LimitQuery {
    limit: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct RunQuery {
    run_id: Option<i32>,
}

pub async fn model_runs(
    State(repo): State<Arc<dyn ZoneRepository>>,
) -> Result<Json<serde_json::Value>, AppError> {
    repo.get_model_runs().await.map(Json)
}

pub async fn zone_predictions(
    Path(zone_id): Path<String>,
    State(repo): State<Arc<dyn ZoneRepository>>,
) -> Result<Json<serde_json::Value>, AppError> {
    repo.get_zone_predictions(&zone_id).await.map(Json)
}

pub async fn severity_contours(
    Query(query): Query<RunQuery>,
    State(repo): State<Arc<dyn ZoneRepository>>,
) -> Result<Json<serde_json::Value>, AppError> {
    repo.get_severity_contours(query.run_id).await.map(Json)
}

pub async fn hotspots(
    Query(query): Query<HotspotsQuery>,
    State(repo): State<Arc<dyn ZoneRepository>>,
) -> Result<Json<serde_json::Value>, AppError> {
    if matches!((query.start, query.end), (Some(start), Some(end)) if start > end) {
        return Err(AppError::InvalidRequest(
            "tanggal mulai hotspot tidak boleh setelah tanggal akhir".into(),
        ));
    }
    repo.get_hotspots(
        query.start,
        query.end,
        query.limit.unwrap_or(1000).clamp(1, 5000),
    )
    .await
    .map(Json)
}

pub async fn burned_area_reference(
    Query(query): Query<LimitQuery>,
    State(repo): State<Arc<dyn ZoneRepository>>,
) -> Result<Json<serde_json::Value>, AppError> {
    repo.get_burned_area_reference(query.limit.unwrap_or(1000).clamp(1, 5000))
        .await
        .map(Json)
}
