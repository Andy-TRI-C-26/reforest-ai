pub(crate) mod analytics;
pub(crate) mod burn_events;
pub(crate) mod contributions;
pub(crate) mod monitoring;
pub(crate) mod recommendations;
pub(crate) mod scenarios;
pub(crate) mod terrain;
pub(crate) mod zones;

use std::sync::Arc;

use axum::{
    routing::{get, post},
    Router,
};
use tower_http::{
    cors::CorsLayer,
    request_id::{MakeRequestUuid, PropagateRequestIdLayer, SetRequestIdLayer},
    trace::{DefaultMakeSpan, TraceLayer},
};

use crate::repository::ZoneRepository;

pub fn router(repository: Arc<dyn ZoneRepository>, cors_origins: &[String]) -> Router {
    let api = Router::new()
        .route("/zones", get(zones::list_zones))
        .route("/zones/:zone_id", get(zones::get_zone))
        .route(
            "/zones/:zone_id/predictions",
            get(analytics::zone_predictions),
        )
        .route(
            "/zones/:zone_id/monitoring",
            get(monitoring::get_monitoring),
        )
        .route(
            "/zones/:zone_id/recommendation",
            get(recommendations::get_recommendation),
        )
        .route("/scenarios", post(scenarios::create_scenario))
        .route("/model/metadata", get(scenarios::model_metadata))
        .route("/model/runs", get(analytics::model_runs))
        .route("/severity-contours", get(analytics::severity_contours))
        .route("/hotspots", get(analytics::hotspots))
        .route(
            "/burned-area-reference",
            get(analytics::burned_area_reference),
        )
        .route("/layers/:layer_id", get(scenarios::layer_metadata))
        .route(
            "/terrain/:zone_id/elevation",
            get(terrain::elevation_heatmap),
        )
        .route("/contributions", get(contributions::get_contributions))
        .route("/burn-events", get(burn_events::list_burn_events))
        .route("/burn-events/:event_id", get(burn_events::get_burn_event))
        .route(
            "/burn-events/:event_id/zones",
            get(burn_events::get_burn_event_zones),
        )
        .route("/burn-events/import", post(burn_events::import_burn_events))
        .route(
            "/import-batches/:batch_id",
            get(burn_events::get_import_batch),
        )
        .with_state(repository);

    let origins = cors_origins
        .iter()
        .filter_map(|origin| origin.parse::<axum::http::HeaderValue>().ok())
        .collect::<Vec<_>>();

    Router::new()
        .route("/health", get(health))
        .nest("/api", api)
        .layer(CorsLayer::new().allow_origin(origins))
        .layer(SetRequestIdLayer::x_request_id(MakeRequestUuid))
        .layer(PropagateRequestIdLayer::x_request_id())
        .layer(
            TraceLayer::new_for_http()
                .make_span_with(DefaultMakeSpan::new().include_headers(true))
                .on_response(
                    |response: &axum::http::Response<_>,
                     latency: std::time::Duration,
                     _span: &tracing::Span| {
                        tracing::info!(
                            status = %response.status(),
                            latency_ms = latency.as_millis(),
                            "backend_http_response"
                        );
                    },
                ),
        )
}

async fn health() -> axum::Json<serde_json::Value> {
    axum::Json(serde_json::json!({ "status": "ok", "service": "reforest-ai-backend" }))
}
