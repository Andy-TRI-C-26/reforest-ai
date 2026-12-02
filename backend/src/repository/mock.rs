use async_trait::async_trait;
use chrono::NaiveDate;
use geojson::GeoJson;
use serde_json::Value;

use crate::{
    error::AppError,
    models::{
        BurnEventDetail, BurnEventSummary, ImportBatchStatus, ImportParams, Zone, ZoneFilter,
    },
    repository::{parse_zone_parts, ZoneRepository},
};

const ZONES_GEOJSON: &str = include_str!("../../data/tumbang-nusa-zones.geojson");
const MODEL_METADATA_JSON: &str = include_str!("../../data/model_metadata.json");
const CONTRIBUTIONS_JSON: &str = include_str!("../../data/contributions.json");

#[derive(Clone)]
pub struct MockZoneRepository {
    zones: Vec<Zone>,
    metadata: Value,
    contributions: Value,
}

impl MockZoneRepository {
    pub fn new() -> Result<Self, String> {
        let geojson: GeoJson = ZONES_GEOJSON
            .parse()
            .map_err(|error| format!("GeoJSON zona tidak valid: {error}"))?;
        let GeoJson::FeatureCollection(collection) = geojson else {
            return Err("Data zona harus berupa GeoJSON FeatureCollection".into());
        };
        let observed_at = NaiveDate::from_ymd_opt(2026, 11, 23)
            .ok_or_else(|| "Tanggal observasi default tidak valid".to_owned())?;

        let zones = collection
            .features
            .into_iter()
            .map(|feature| parse_zone(feature, observed_at))
            .collect::<Result<Vec<_>, String>>()?;

        if zones.is_empty() {
            return Err("GeoJSON zona tidak berisi feature".into());
        }
        let metadata: Value = serde_json::from_str(MODEL_METADATA_JSON)
            .map_err(|error| format!("Metadata model tidak valid: {error}"))?;
        let contributions: Value = serde_json::from_str(CONTRIBUTIONS_JSON)
            .map_err(|error| format!("Data kontribusi tidak valid: {error}"))?;
        Ok(Self {
            zones,
            metadata,
            contributions,
        })
    }

    pub fn with_data(zones: Vec<Zone>, metadata: Value) -> Self {
        let contributions = serde_json::from_str(CONTRIBUTIONS_JSON).unwrap_or_default();
        Self {
            zones,
            metadata,
            contributions,
        }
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

#[async_trait]
impl ZoneRepository for MockZoneRepository {
    async fn list_zones_filtered(&self, filter: &ZoneFilter) -> Result<Vec<Zone>, AppError> {
        let mut zones = self.zones.clone();
        if let Some(ref origin) = filter.origin {
            zones.retain(|_z| origin == "seed_demo");
        }
        if let Some(ref _event_id) = filter.event_id {
            zones.retain(|_z| false);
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
        Ok(self.contributions.clone())
    }

    async fn list_burn_events(&self) -> Result<Vec<BurnEventSummary>, AppError> {
        Ok(vec![])
    }

    async fn get_burn_event(&self, _event_id: &str) -> Result<Option<BurnEventDetail>, AppError> {
        Ok(None)
    }

    async fn get_burn_event_zones(&self, _event_id: &str) -> Result<Vec<Zone>, AppError> {
        Ok(vec![])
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
    fn loads_zones_from_geojson_with_valid_coordinates() {
        let repository = MockZoneRepository::new().expect("GeoJSON should load");
        assert!(!repository.zones.is_empty());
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
