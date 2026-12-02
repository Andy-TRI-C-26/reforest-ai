use std::sync::Arc;

use axum::{
    body::Body,
    http::{Request, StatusCode},
    Router,
};
use chrono::NaiveDate;
use geojson::{Geometry, Value as GeoValue};
use reforest_backend::{
    app,
    models::{RestorationPriority, Severity, Zone},
    repository::{postgres::empty_model_metadata_response, MockZoneRepository},
};
use serde_json::{json, Value};
use tower::ServiceExt;

fn test_app() -> Router {
    app(Arc::new(
        MockZoneRepository::new().expect("GeoJSON should load"),
    ))
}

fn sample_polygon() -> Geometry {
    Geometry::new(GeoValue::Polygon(vec![vec![
        vec![114.0, -2.3],
        vec![114.01, -2.3],
        vec![114.01, -2.31],
        vec![114.0, -2.31],
        vec![114.0, -2.3],
    ]]))
}

#[tokio::test]
async fn health_check_works() {
    let response = test_app()
        .oneshot(Request::get("/health").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
}

#[tokio::test]
async fn zones_are_geojson_and_complete() {
    let response = test_app()
        .oneshot(Request::get("/api/zones").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    let json: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(json["type"], "FeatureCollection");
    assert!(!json["features"].as_array().unwrap().is_empty());
}

#[tokio::test]
async fn model_metadata_is_served_from_backend_data() {
    let response = test_app()
        .oneshot(
            Request::get("/api/model/metadata")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    let json: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(json["model"], "Random Forest");
    assert!(json["feature_importance"].is_array());
}

#[tokio::test]
async fn contributions_are_served_from_backend_data() {
    let response = test_app()
        .oneshot(
            Request::get("/api/contributions")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    let json: Value = serde_json::from_slice(&body).unwrap();
    assert!(json["partners"].is_array());
    assert!(!json["partners"].as_array().unwrap().is_empty());
}

#[tokio::test]
async fn missing_zone_is_404() {
    let response = test_app()
        .oneshot(Request::get("/api/zones/nope").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn scenario_rejects_out_of_range_year() {
    let request = Request::post("/api/scenarios")
        .header("content-type", "application/json")
        .body(Body::from(r#"{"zone_id":"ZONA-TN-01","year":11}"#))
        .unwrap();
    let response = test_app().oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
}

#[test]
fn severity_thresholds_are_inclusive() {
    use reforest_backend::services::severity::{priority, severity};
    assert_eq!(severity(0.10), Severity::Low);
    assert_eq!(severity(0.26), Severity::Low);
    assert_eq!(severity(0.27), Severity::ModerateLow);
    assert_eq!(severity(0.43), Severity::ModerateLow);
    assert_eq!(severity(0.44), Severity::ModerateHigh);
    assert_eq!(severity(0.66), Severity::High);
    assert_eq!(priority(0.44), RestorationPriority::Priority1);
    assert_eq!(priority(0.27), RestorationPriority::Priority2);
}

#[tokio::test]
async fn trained_pipeline_output_preserves_new_and_legacy_fields() {
    let zone = Zone {
        id: "ZONA-RF-01".into(),
        name: "Blok RF".into(),
        geometry: sample_polygon(),
        area_ha: 120.5,
        nbr_pre: Some(0.68),
        nbr_post: Some(0.12),
        dnbr: Some(0.56),
        ndvi: Some(0.32),
        peat_depth_m: Some(3.5),
        canal_distance_m: Some(250.0),
        water_table_cm: Some(-65.0),
        priority: RestorationPriority::Priority1,
        severity: Severity::ModerateHigh,
        observed_at: NaiveDate::from_ymd_opt(2026, 11, 23),
        model_confidence: Some(0.8421),
        predicted_severity: Some("Keparahan Sedang-Tinggi".into()),
        pixel_count: Some(12450),
        prediction_source: Some("random_forest".into()),
        model_run_id: Some(7),
        class_share: Some(vec![0.02, 0.08, 0.15, 0.65, 0.10]),
        origin: Some("seed_demo".into()),
        event_id: None,
    };
    let metadata = json!({
        "model": "Random Forest",
        "status": "trained",
        "label_source": "dnbr_proxy",
        "accuracy_percent": 94.2,
        "macro_f1_percent": 91.8,
        "validation": "Spatial block 5-fold cross-validation (1000 m blocks) against dNBR-threshold proxy labels",
        "training_target": "dNBR severity thresholds; not field-verified labels",
        "metric_note": "Measures agreement with dNBR thresholds, not real-world accuracy.",
        "confidence_score": 0.8812,
        "class_labels": [
            "Tidak Terbakar",
            "Keparahan Rendah",
            "Keparahan Sedang-Rendah",
            "Keparahan Sedang-Tinggi",
            "Keparahan Tinggi"
        ],
        "confusion_matrix": [[100, 2, 0, 0, 0], [1, 80, 3, 0, 0], [0, 2, 70, 2, 0], [0, 0, 2, 60, 1], [0, 0, 0, 1, 50]],
        "feature_importance": [
            {"feature": "dNBR", "importance": 0.42},
            {"feature": "NDVI_post", "importance": 0.21},
            {"feature": "NBR_post", "importance": 0.15},
            {"feature": "NBR_pre", "importance": 0.10},
            {"feature": "NDWI_post", "importance": 0.07},
            {"feature": "peat_depth", "importance": 0.05}
        ],
        "model_run_id": 7
    });

    let app = app(Arc::new(MockZoneRepository::with_data(
        vec![zone],
        metadata,
    )));

    let zones_res = app
        .clone()
        .oneshot(Request::get("/api/zones").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(zones_res.status(), StatusCode::OK);
    let zones_json: Value = serde_json::from_slice(
        &axum::body::to_bytes(zones_res.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    let props = &zones_json["features"][0]["properties"];
    assert_eq!(props["id"], "ZONA-RF-01");
    assert_eq!(props["severity"], "Keparahan Sedang-Tinggi");
    assert_eq!(props["model_confidence"], 0.8421);
    assert_eq!(props["pixel_count"], 12450);
    assert_eq!(props["prediction_source"], "random_forest");
    assert_eq!(props["model_run_id"], 7);
    assert_eq!(props["class_share"].as_array().unwrap().len(), 5);

    let meta_res = app
        .oneshot(
            Request::get("/api/model/metadata")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(meta_res.status(), StatusCode::OK);
    let meta_json: Value = serde_json::from_slice(
        &axum::body::to_bytes(meta_res.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(meta_json["status"], "trained");
    assert_eq!(meta_json["label_source"], "dnbr_proxy");
    assert_eq!(meta_json["feature_importance"].as_array().unwrap().len(), 6);
}

#[tokio::test]
async fn fallback_not_trained_passes_null_metrics_without_faking() {
    let zone = Zone {
        id: "ZONA-FB-01".into(),
        name: "Blok Fallback".into(),
        geometry: sample_polygon(),
        area_ha: 50.0,
        nbr_pre: Some(0.5),
        nbr_post: Some(0.1),
        dnbr: Some(0.4),
        ndvi: Some(0.35),
        peat_depth_m: None,
        canal_distance_m: None,
        water_table_cm: None,
        priority: RestorationPriority::Priority2,
        severity: Severity::ModerateLow,
        observed_at: None,
        model_confidence: None,
        predicted_severity: Some("Keparahan Sedang-Rendah".into()),
        pixel_count: None,
        prediction_source: Some("dnbr_threshold_fallback".into()),
        model_run_id: Some(8),
        class_share: None,
        origin: Some("seed_demo".into()),
        event_id: None,
    };
    let metadata = json!({
        "model": "Random Forest",
        "status": "fallback_not_trained",
        "reason": "Sentinel-2 raster not available",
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
        "warnings": ["Model tidak dilatih; menggunakan ambang dNBR."]
    });

    let app = app(Arc::new(MockZoneRepository::with_data(
        vec![zone],
        metadata,
    )));

    let zones_res = app
        .clone()
        .oneshot(Request::get("/api/zones").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(zones_res.status(), StatusCode::OK);
    let zones_json: Value = serde_json::from_slice(
        &axum::body::to_bytes(zones_res.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    let props = &zones_json["features"][0]["properties"];
    assert!(props["model_confidence"].is_null());
    assert_eq!(props["prediction_source"], "dnbr_threshold_fallback");

    let meta_res = app
        .oneshot(
            Request::get("/api/model/metadata")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(meta_res.status(), StatusCode::OK);
    let meta_json: Value = serde_json::from_slice(
        &axum::body::to_bytes(meta_res.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(meta_json["status"], "fallback_not_trained");
    assert!(meta_json["accuracy_percent"].is_null());
    assert!(meta_json["validation"].is_null());
    assert!(meta_json["confidence_score"].is_null());
    assert!(meta_json["confusion_matrix"].is_null());
    assert_eq!(meta_json["feature_importance"].as_array().unwrap().len(), 0);
}

#[tokio::test]
async fn static_export_generation_works() {
    let tmp_dir = std::env::temp_dir().join("reforest_static_test");
    let _ = tokio::fs::remove_dir_all(&tmp_dir).await;
    let repo = Arc::new(MockZoneRepository::new().expect("mock repo"));

    reforest_backend::services::static_export::generate_static(
        repo,
        tmp_dir.to_str().unwrap(),
        "tree",
    )
    .await
    .expect("static export should succeed");

    let manifest_path = tmp_dir.join("manifest.json");
    assert!(manifest_path.exists());

    let manifest_content = tokio::fs::read_to_string(&manifest_path)
        .await
        .expect("read manifest");
    let manifest_json: Value =
        serde_json::from_str(&manifest_content).expect("parse manifest json");
    assert_eq!(manifest_json["schema_version"], "1.0");
    assert!(manifest_json["files"]["api/zones.json"].is_object());

    let zones_json_path = tmp_dir.join("api/zones.json");
    assert!(zones_json_path.exists());
    let _ = tokio::fs::remove_dir_all(&tmp_dir).await;
}

#[tokio::test]
async fn empty_tables_return_clean_empty_responses() {
    let app = app(Arc::new(MockZoneRepository::with_data(
        vec![],
        empty_model_metadata_response(),
    )));

    let zones_res = app
        .clone()
        .oneshot(Request::get("/api/zones").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(zones_res.status(), StatusCode::OK);
    let zones_json: Value = serde_json::from_slice(
        &axum::body::to_bytes(zones_res.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(zones_json["type"], "FeatureCollection");
    assert_eq!(zones_json["features"].as_array().unwrap().len(), 0);

    let meta_res = app
        .oneshot(
            Request::get("/api/model/metadata")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(meta_res.status(), StatusCode::OK);
    let meta_json: Value = serde_json::from_slice(
        &axum::body::to_bytes(meta_res.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(meta_json["status"], "not_available");
    assert!(meta_json["accuracy_percent"].is_null());
}

#[tokio::test]
async fn minimal_zone_without_spectral_fields_does_not_crash() {
    let zone = Zone {
        id: "ZONA-MIN-01".into(),
        name: "ZONA-MIN-01".into(),
        geometry: sample_polygon(),
        area_ha: 25.0,
        nbr_pre: None,
        nbr_post: None,
        dnbr: None,
        ndvi: None,
        peat_depth_m: None,
        canal_distance_m: None,
        water_table_cm: None,
        priority: RestorationPriority::Priority2,
        severity: Severity::ModerateLow,
        observed_at: None,
        model_confidence: None,
        predicted_severity: None,
        pixel_count: None,
        prediction_source: Some("dnbr_threshold_fallback".into()),
        model_run_id: None,
        class_share: None,
        origin: Some("seed_demo".into()),
        event_id: None,
    };
    let app = app(Arc::new(MockZoneRepository::with_data(
        vec![zone],
        empty_model_metadata_response(),
    )));

    let zone_res = app
        .clone()
        .oneshot(
            Request::get("/api/zones/ZONA-MIN-01")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(zone_res.status(), StatusCode::OK);

    let mon_res = app
        .clone()
        .oneshot(
            Request::get("/api/zones/ZONA-MIN-01/monitoring")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(mon_res.status(), StatusCode::OK);
    let mon_json: Value = serde_json::from_slice(
        &axum::body::to_bytes(mon_res.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert!(mon_json["canopy_recovery_percent"].is_null());
    assert!(mon_json["peat_health_index"].is_null());

    let rec_res = app
        .clone()
        .oneshot(
            Request::get("/api/zones/ZONA-MIN-01/recommendation")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(rec_res.status(), StatusCode::OK);

    let scen_res = app
        .oneshot(
            Request::post("/api/scenarios")
                .header("content-type", "application/json")
                .body(Body::from(r#"{"zone_id":"ZONA-MIN-01","year":3}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(scen_res.status(), StatusCode::OK);
    let scen_json: Value = serde_json::from_slice(
        &axum::body::to_bytes(scen_res.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert!(scen_json["water_table_cm"].is_null());
}
