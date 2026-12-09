use chrono::NaiveDate;
use geojson::Geometry;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub enum Severity {
    #[serde(rename = "Tidak Terbakar")]
    Unburned,
    #[serde(rename = "Keparahan Rendah")]
    Low,
    #[serde(rename = "Keparahan Sedang-Rendah")]
    ModerateLow,
    #[serde(rename = "Keparahan Sedang-Tinggi")]
    ModerateHigh,
    #[serde(rename = "Keparahan Tinggi")]
    High,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub enum RestorationPriority {
    #[serde(rename = "PRIORITY_1")]
    Priority1,
    #[serde(rename = "PRIORITY_2")]
    Priority2,
    #[serde(rename = "PRIORITY_3")]
    Priority3,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Zone {
    pub id: String,
    pub name: String,
    pub geometry: Geometry,
    pub area_ha: f64,
    pub nbr_pre: Option<f64>,
    pub nbr_post: Option<f64>,
    pub dnbr: Option<f64>,
    pub ndvi: Option<f64>,
    pub peat_depth_m: Option<f64>,
    pub canal_distance_m: Option<f64>,
    pub water_table_cm: Option<f64>,
    pub priority: RestorationPriority,
    pub severity: Severity,
    pub observed_at: Option<NaiveDate>,
    pub model_confidence: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub predicted_severity: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pixel_count: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prediction_source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_run_id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub class_share: Option<Vec<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub origin: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub event_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub elevation_m: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub slope_deg: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rain_post_mm: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dnbr_mean: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ndvi_pre_mean: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ndvi_post_mean: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub severity_class: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub feature_means: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub class_probabilities: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub area_by_class_ha: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_run_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub soil_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub soil_wrb_class: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub soil_ph: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub soil_soc_g_kg: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub soil_clay_pct: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub soil_sand_pct: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub soil_source: Option<String>,
}

impl Zone {
    pub fn validate(&self) -> Result<(), String> {
        let bounded = |value: f64| value.is_finite() && (-1.0..=1.0).contains(&value);
        if self.ndvi.is_some_and(|v| !bounded(v))
            || self.nbr_pre.is_some_and(|v| !bounded(v))
            || self.nbr_post.is_some_and(|v| !bounded(v))
            || self.ndvi_pre_mean.is_some_and(|v| !bounded(v))
            || self.ndvi_post_mean.is_some_and(|v| !bounded(v))
        {
            return Err("NDVI dan NBR harus berada pada rentang -1 sampai 1".into());
        }
        if self
            .dnbr
            .is_some_and(|v| !v.is_finite() || !(-2.0..=2.0).contains(&v))
            || self
                .dnbr_mean
                .is_some_and(|v| !v.is_finite() || !(-2.0..=2.0).contains(&v))
            || self.peat_depth_m.is_some_and(|v| !v.is_finite() || v < 0.0)
            || self
                .canal_distance_m
                .is_some_and(|v| !v.is_finite() || v < 0.0)
            || self.water_table_cm.is_some_and(|v| !v.is_finite())
            || !self.area_ha.is_finite()
            || self.area_ha <= 0.0
            || self
                .model_confidence
                .is_some_and(|v| !v.is_finite() || !(0.0..=1.0).contains(&v))
            || self.elevation_m.is_some_and(|v| !v.is_finite())
            || self.slope_deg.is_some_and(|v| !v.is_finite() || v < 0.0)
            || self.rain_post_mm.is_some_and(|v| !v.is_finite() || v < 0.0)
            || self.severity_class.is_some_and(|v| !(0..=4).contains(&v))
        {
            return Err("nilai numerik zona berada di luar batas".into());
        }
        Ok(())
    }
}
