use async_trait::async_trait;
use chrono::{Datelike, NaiveDate};
use geojson::GeoJson;
use serde_json::{json, Value};

use crate::{
    error::AppError,
    models::{
        BurnEventDetail, BurnEventSummary, ImportBatchStatus, ImportParams, Zone, ZoneFilter,
    },
    repository::{load_optional_json_file, parse_zone_parts, ZoneRepository},
};

fn mock_model_metadata() -> Value {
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
        "feature_names": [],
        "feature_groups": [],
        "data_sources": null,
        "warnings": ["Metadata model belum tersedia dalam mode demo."]
    })
}

#[derive(Clone)]
pub struct MockZoneRepository {
    zones: Vec<Zone>,
    metadata: Value,
    burn_events: Vec<BurnEventDetail>,
}

impl MockZoneRepository {
    pub fn new() -> Result<Self, String> {
        let observed_at = NaiveDate::from_ymd_opt(2026, 11, 23)
            .ok_or_else(|| "Tanggal observasi default tidak valid".to_owned())?;

        let zones = match load_optional_json_file::<GeoJson>("tumbang-nusa-zones.geojson")? {
            Some(GeoJson::FeatureCollection(collection)) => collection
                .features
                .into_iter()
                .map(|feature| parse_zone(feature, observed_at))
                .collect::<Result<Vec<_>, String>>()?,
            Some(_) => return Err("Data zona harus berupa GeoJSON FeatureCollection".into()),
            None => {
                tracing::warn!(
                    "backend/data/tumbang-nusa-zones.geojson is missing; mock zones are empty"
                );
                Vec::new()
            }
        };
        let metadata = mock_model_metadata();
        let burn_events = load_optional_json_file::<Vec<BurnEventDetail>>("burn_events.json")?
            .unwrap_or_default();
        Ok(Self {
            zones,
            metadata,
            burn_events,
        })
    }

    pub fn with_data(zones: Vec<Zone>, metadata: Value) -> Self {
        Self {
            zones,
            metadata,
            burn_events: vec![],
        }
    }

    pub fn with_burn_events(mut self, burn_events: Vec<BurnEventDetail>) -> Self {
        self.burn_events = burn_events;
        self
    }
}

fn parse_zone(feature: geojson::Feature, observed_at: NaiveDate) -> Result<Zone, String> {
    let properties = feature
        .properties
        .ok_or_else(|| "Feature zona tidak memiliki properties".to_owned())?;
    let geometry = feature
        .geometry
        .ok_or_else(|| "Feature zona tidak memiliki geometry".to_owned())?;
    let id = properties
        .get("id")
        .and_then(|value| value.as_str())
        .map(str::to_owned)
        .or_else(|| {
            feature.id.as_ref().map(|fid| match fid {
                geojson::feature::Id::String(s) => s.clone(),
                geojson::feature::Id::Number(n) => n.to_string(),
            })
        })
        .ok_or_else(|| "Properti zona 'id' tidak ditemukan".to_owned())?;

    parse_zone_parts(id, geometry, &properties, None, Some(observed_at))
}

fn geometry_intersects_bbox(geometry: &geojson::Geometry, bbox: (f64, f64, f64, f64)) -> bool {
    let (min_lon, min_lat, max_lon, max_lat) = bbox;
    let mut g_min_lon = f64::INFINITY;
    let mut g_min_lat = f64::INFINITY;
    let mut g_max_lon = f64::NEG_INFINITY;
    let mut g_max_lat = f64::NEG_INFINITY;

    let mut visit_coords = |coords: &[f64]| {
        if coords.len() >= 2 {
            g_min_lon = g_min_lon.min(coords[0]);
            g_max_lon = g_max_lon.max(coords[0]);
            g_min_lat = g_min_lat.min(coords[1]);
            g_max_lat = g_max_lat.max(coords[1]);
        }
    };

    match &geometry.value {
        geojson::Value::Point(pt) => visit_coords(pt),
        geojson::Value::Polygon(rings) => {
            for pt in rings.iter().flatten() {
                visit_coords(pt);
            }
        }
        geojson::Value::MultiPolygon(polys) => {
            for pt in polys.iter().flatten().flatten() {
                visit_coords(pt);
            }
        }
        _ => return true,
    }

    if !g_min_lon.is_finite() {
        return false;
    }
    g_max_lon >= min_lon && g_min_lon <= max_lon && g_max_lat >= min_lat && g_min_lat <= max_lat
}

#[async_trait]
impl ZoneRepository for MockZoneRepository {
    async fn list_zones_filtered(&self, filter: &ZoneFilter) -> Result<Vec<Zone>, AppError> {
        let mut zones = self.zones.clone();
        if let Some(ref origin) = filter.origin {
            zones.retain(|z| z.origin.as_deref().unwrap_or("seed_demo") == origin);
        }
        if let Some(ref event_id) = filter.event_id {
            zones.retain(|z| z.event_id.as_deref() == Some(event_id.as_str()));
        }
        if let Some(year) = filter.year {
            zones.retain(|z| z.observed_at.is_some_and(|d| d.year() == year));
        }
        if let Some(bbox) = filter.bbox {
            zones.retain(|z| geometry_intersects_bbox(&z.geometry, bbox));
        }
        if let Some(limit) = filter.limit {
            let offset = filter.offset.unwrap_or(0) as usize;
            let start = offset.min(zones.len());
            let end = (start + limit as usize).min(zones.len());
            zones = zones[start..end].to_vec();
        }
        Ok(zones)
    }

    async fn get_zone(&self, zone_id: &str) -> Result<Option<Zone>, AppError> {
        Ok(self.zones.iter().find(|zone| zone.id == zone_id).cloned())
    }

    async fn get_model_metadata(&self) -> Result<Value, AppError> {
        Ok(self.metadata.clone())
    }

    async fn get_contributions(&self) -> Result<Value, AppError> {
        Err(AppError::ContributionsNotFound)
    }

    async fn list_burn_events(&self) -> Result<Vec<BurnEventSummary>, AppError> {
        Ok(self
            .burn_events
            .iter()
            .map(|e| BurnEventSummary {
                id: e.id.clone(),
                area_ha: e.area_ha,
                fire_start: e.fire_start,
                fire_end: e.fire_end,
                year: e.year,
                source: e.source.clone(),
                created_at: e.created_at,
            })
            .collect())
    }

    async fn get_burn_event(&self, event_id: &str) -> Result<Option<BurnEventDetail>, AppError> {
        Ok(self.burn_events.iter().find(|e| e.id == event_id).cloned())
    }

    async fn get_burn_event_zones(&self, event_id: &str) -> Result<Vec<Zone>, AppError> {
        Ok(self
            .zones
            .iter()
            .filter(|z| z.event_id.as_deref() == Some(event_id))
            .cloned()
            .collect())
    }

    async fn import_burn_events_file(
        &self,
        _filename: String,
        _data: &[u8],
        _params: ImportParams,
    ) -> Result<i64, AppError> {
        Ok(1)
    }

    async fn get_import_batch(&self, batch_id: i64) -> Result<Option<ImportBatchStatus>, AppError> {
        Ok(Some(ImportBatchStatus {
            id: batch_id,
            filename: "mock.geojson".to_owned(),
            sha256: "mockhash".to_owned(),
            uploaded_at: chrono::Utc::now(),
            status: "done".to_owned(),
            rows_total: 1,
            rows_ok: 1,
            rows_rejected: 0,
            params: serde_json::json!({}),
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{RestorationPriority, Severity};

    #[test]
    fn loads_optional_zones_from_geojson_with_valid_coordinates() {
        let repository = MockZoneRepository::new().expect("mock repository should initialize");
        assert!(repository.zones.iter().all(|zone| {
            let geojson::Value::Polygon(rings) = &zone.geometry.value else {
                return false;
            };
            rings
                .iter()
                .flatten()
                .all(|coordinate| coordinate[0] > 100.0 && coordinate[0] < 120.0)
        }));
    }

    #[test]
    fn uses_unavailable_metadata_without_ml_output() {
        let repository = MockZoneRepository::new().expect("mock repository should initialize");
        assert_eq!(repository.metadata["status"], "not_available");
        assert_eq!(
            repository.metadata["warnings"][0],
            "Metadata model belum tersedia dalam mode demo."
        );
    }

    #[test]
    fn uses_model_predictions_when_geojson_has_them() {
        let feature: geojson::Feature = serde_json::from_str(
            r#"{
                "type":"Feature",
                "properties":{
                    "id":"zone-ml","name":"ML zone","area_ha":1,
                    "nbr_pre":0.7,"nbr_post":0.5,"dnbr":0.2,"ndvi":0.4,
                    "peat_depth_m":2,"canal_distance_m":100,"water_table_cm":-50,
                    "predicted_severity":"Keparahan Tinggi","model_confidence":0.97
                },
                "geometry":{"type":"Polygon","coordinates":[[[114,-2],[114.01,-2],[114.01,-2.01],[114,-2.01],[114,-2]]]}
            }"#,
        )
        .expect("valid feature");
        let zone = parse_zone(
            feature,
            NaiveDate::from_ymd_opt(2026, 11, 23).expect("valid date"),
        )
        .expect("zone should load");
        assert_eq!(zone.severity, Severity::High);
        assert_eq!(zone.priority, RestorationPriority::Priority1);
        assert_eq!(zone.model_confidence, Some(0.97));
    }

    #[test]
    fn handles_minimal_properties_and_null_confidence() {
        let feature: geojson::Feature = serde_json::from_str(
            r#"{
                "type":"Feature",
                "properties":{
                    "id":"zone-min",
                    "area_ha":12.5,
                    "severity":"Keparahan Sedang-Rendah",
                    "model_confidence":null,
                    "prediction_source":"dnbr_threshold_fallback"
                },
                "geometry":{"type":"Polygon","coordinates":[[[114,-2],[114.01,-2],[114.01,-2.01],[114,-2.01],[114,-2]]]}
            }"#,
        )
        .expect("valid feature");
        let zone = parse_zone(
            feature,
            NaiveDate::from_ymd_opt(2026, 11, 23).expect("valid date"),
        )
        .expect("minimal zone should load without crashing");
        assert_eq!(zone.id, "zone-min");
        assert_eq!(zone.name, "zone-min");
        assert_eq!(zone.model_confidence, None);
        assert_eq!(zone.dnbr, None);
        assert_eq!(zone.ndvi, None);
        assert_eq!(
            zone.prediction_source.as_deref(),
            Some("dnbr_threshold_fallback")
        );
    }
}
