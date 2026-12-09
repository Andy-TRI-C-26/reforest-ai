use std::sync::Arc;

use axum::{
    extract::{Path, State},
    Json,
};
use serde::{Deserialize, Serialize};

use crate::{
    error::AppError,
    models::{Severity, Zone},
    repository::ZoneRepository,
};

#[derive(Debug, Deserialize)]
pub struct ScenarioRequest {
    pub zone_id: String,
    pub year: u8,
    #[serde(default)]
    pub scenario: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct ScenarioResponse {
    pub zone_id: String,
    pub year: u8,
    pub scenario: String,
    pub burn_scar_opacity: f64,
    pub vegetation_scale: f64,
    pub canal_blocks_visible: bool,
    pub restored_tree_count: u32,
    pub canopy_recovery_percent: f64,
    pub carbon_sequestration_t_per_ha: f64,
    pub water_table_cm: Option<f64>,
}

pub async fn create_scenario(
    State(repo): State<Arc<dyn ZoneRepository>>,
    Json(request): Json<ScenarioRequest>,
) -> Result<Json<ScenarioResponse>, AppError> {
    let zone = repo
        .get_zone(&request.zone_id)
        .await?
        .ok_or(AppError::ZoneNotFound)?;
    let mode = request.scenario.as_deref().unwrap_or("rewetting");
    let res = compute_scenario_response_with_mode(&zone, request.year, mode)?;
    Ok(Json(res))
}

pub fn compute_scenario_response(zone: &Zone, year: u8) -> Result<ScenarioResponse, AppError> {
    compute_scenario_response_with_mode(zone, year, "rewetting")
}

pub fn compute_scenario_response_with_mode(
    zone: &Zone,
    year: u8,
    scenario: &str,
) -> Result<ScenarioResponse, AppError> {
    if scenario != "rewetting" && scenario != "no_intervention" {
        return Err(AppError::InvalidRequest("skenario tidak didukung".into()));
    }
    if year > 10 {
        return Err(AppError::YearOutOfRange);
    }
    let yr = f64::from(year);
    let peat_depth = zone.peat_depth_m.unwrap_or(3.0);
    let canal_dist = zone.canal_distance_m.unwrap_or(500.0);

    if scenario == "no_intervention" {
        let burn_scar_opacity = if year == 0 {
            1.0
        } else {
            (1.0 - (yr / 10.0) * 0.28).max(0.72)
        };
        let vegetation_scale = if year == 0 {
            0.35
        } else {
            (0.35 + 0.14 * (yr / 10.0)).min(0.5)
        };
        let canopy_recovery_percent = if year == 0 {
            5.0
        } else {
            (5.0 + 17.0 * (yr / 10.0)).round().min(22.0)
        };
        let carbon_sequestration_t_per_ha = if year == 0 {
            0.0
        } else {
            peat_depth * 0.4 * (yr / 10.0)
        };
        let water_table_cm = zone.water_table_cm.map(|wt| {
            if year == 0 {
                wt
            } else {
                (wt - yr * 1.2).max(-95.0)
            }
        });

        return Ok(ScenarioResponse {
            zone_id: zone.id.clone(),
            year,
            scenario: "no_intervention".into(),
            burn_scar_opacity,
            vegetation_scale,
            canal_blocks_visible: false,
            restored_tree_count: 0,
            canopy_recovery_percent,
            carbon_sequestration_t_per_ha,
            water_table_cm,
        });
    }

    let severity_factor = match &zone.severity {
        Severity::High => 0.8,
        Severity::ModerateHigh => 0.9,
        Severity::ModerateLow => 1.1,
        Severity::Low => 1.3,
        Severity::Unburned => 1.5,
    };

    let burn_scar_opacity = if year == 0 {
        1.0
    } else {
        (1.0 - (yr / 10.0).powf(0.8) * 0.85).max(0.15)
    };

    let max_growth = 1.1;
    let base_growth = 0.35;
    let vegetation_scale = if year == 0 {
        base_growth
    } else {
        let growth_progress = 1.0 - (-0.3 * yr).exp();
        (base_growth + (max_growth - base_growth) * growth_progress * severity_factor).min(1.2)
    };

    let canal_blocks_visible =
        year >= 2 && matches!(&zone.severity, Severity::High | Severity::ModerateHigh);

    let restored_tree_count = if year == 0 {
        0
    } else {
        let density_per_ha = 400.0;
        let progress = 1.0 - (-0.25 * yr).exp();
        (zone.area_ha * density_per_ha * progress * 0.75).round() as u32
    };

    let canopy_recovery_percent = if year == 0 {
        5.0
    } else {
        let max_canopy = 92.0;
        (max_canopy * (1.0 - (-0.22 * yr * severity_factor).exp()))
            .min(max_canopy)
            .round()
    };

    let carbon_sequestration_t_per_ha = if year == 0 {
        0.0
    } else {
        let carbon_capacity = peat_depth * 4.5;
        (carbon_capacity * (1.0 - (-0.2 * yr).exp())).min(carbon_capacity)
    };

    let water_table_cm = zone.water_table_cm.map(|wt| {
        if year == 0 {
            wt
        } else {
            let blocking_bonus = if canal_blocks_visible { 18.0 } else { 5.0 };
            let distance_penalty = (canal_dist / 1000.0).min(2.0);
            let improvement = (yr * (blocking_bonus / distance_penalty)).min(45.0);
            (wt + improvement).min(-30.0)
        }
    });

    Ok(ScenarioResponse {
        zone_id: zone.id.clone(),
        year,
        scenario: "rewetting".into(),
        burn_scar_opacity,
        vegetation_scale,
        canal_blocks_visible,
        restored_tree_count,
        canopy_recovery_percent,
        carbon_sequestration_t_per_ha,
        water_table_cm,
    })
}

pub async fn model_metadata(
    State(repo): State<Arc<dyn ZoneRepository>>,
) -> Result<Json<serde_json::Value>, AppError> {
    repo.get_model_metadata().await.map(Json)
}

pub async fn layer_metadata(
    Path(layer_id): Path<String>,
) -> Result<Json<serde_json::Value>, AppError> {
    let layer = match layer_id.as_str() {
        "rgb" => ("rgb", "True color satellite imagery", "EPSG:4326"),
        "dnbr" => ("dnbr", "Burn severity dNBR", "EPSG:4326"),
        "priority" => ("priority", "Restoration priority", "EPSG:4326"),
        _ => return Err(AppError::InvalidRequest("layer tidak didukung".into())),
    };
    Ok(Json(
        serde_json::json!({"id": layer.0, "name": layer.1, "crs": layer.2}),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::RestorationPriority;
    use geojson::{Geometry, Value as GeoValue};

    fn dummy_zone() -> Zone {
        serde_json::from_value(serde_json::json!({
            "id": "Z-TEST",
            "name": "Test Zone",
            "geometry": Geometry::new(GeoValue::Polygon(vec![vec![
                vec![114.0, -2.3],
                vec![114.01, -2.3],
                vec![114.01, -2.31],
                vec![114.0, -2.3],
            ]])),
            "area_ha": 50.0,
            "peat_depth_m": 3.0,
            "canal_distance_m": 200.0,
            "water_table_cm": -55.0,
            "priority": RestorationPriority::Priority1,
            "severity": Severity::High
        }))
        .unwrap()
    }

    #[test]
    fn no_intervention_has_lower_recovery_than_rewetting() {
        let z = dummy_zone();
        let rw = compute_scenario_response_with_mode(&z, 5, "rewetting").unwrap();
        let ni = compute_scenario_response_with_mode(&z, 5, "no_intervention").unwrap();
        assert_eq!(rw.scenario, "rewetting");
        assert_eq!(ni.scenario, "no_intervention");
        assert_eq!(ni.restored_tree_count, 0);
        assert!(!ni.canal_blocks_visible);
        assert!(rw.canopy_recovery_percent > ni.canopy_recovery_percent);
        assert!(rw.carbon_sequestration_t_per_ha > ni.carbon_sequestration_t_per_ha);
    }
}
