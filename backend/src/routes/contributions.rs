use std::sync::Arc;

use axum::{extract::State, Json};
use serde_json::Value;

use crate::{error::AppError, repository::ZoneRepository};

pub async fn get_contributions(
    State(repo): State<Arc<dyn ZoneRepository>>,
) -> Result<Json<Value>, AppError> {
    repo.get_contributions().await.map(Json)
}
