use std::sync::Arc;

use axum::{
    extract::{Path, State},
    Json,
};
use serde::{Deserialize, Serialize};

use crate::{error::AppError, models::Severity, repository::ZoneRepository};

#[derive(Debug, Deserialize)]
pub struct ScenarioRequest {
    pub zone_id: String,
    pub year: u8,
}

#[derive(Debug, Serialize)]
pub struct ScenarioResponse {
    pub zone_id: String,
    pub year: u8,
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
    if request.year > 10 {
        return Err(AppError::YearOutOfRange);
    }
    let zone = repo
        .get_zone(&request.zone_id)
        .await?
        .ok_or(AppError::ZoneNotFound)?;
    let year = f64::from(request.year);

    // Ambil karakteristik asli zona dari database/model (dengan fallback aman jika None)
    let peat_depth = zone.peat_depth_m.unwrap_or(3.0);
    let canal_dist = zone.canal_distance_m.unwrap_or(500.0);

    // Tentukan koefisien keparahan (severity) untuk laju pemulihan
    let severity_factor = match &zone.severity {
        Severity::High => 0.8, // Rusak berat, butuh waktu lebih lama di awal
        Severity::ModerateHigh => 0.9,
        Severity::ModerateLow => 1.1,
        Severity::Low => 1.3,      // Pulih lebih cepat
        Severity::Unburned => 1.5, // Tidak terbakar / stabil
    };

    // 1. Burn scar opacity: Meluruh secara non-linier (eksponensial melandai)
    let burn_scar_opacity = if request.year == 0 {
        1.0
    } else {
        (1.0 - (year / 10.0).powf(0.8) * 0.85).max(0.15)
    };

    // 2. Vegetation scale: Pertumbuhan vegetasi logistik (cepat di awal, melambat mendekati tahun ke-10)
    let max_growth = 1.1;
    let base_growth = 0.35;
    let vegetation_scale = if request.year == 0 {
        base_growth
    } else {
        let growth_progress = 1.0 - (-0.3 * year).exp();
        (base_growth + (max_growth - base_growth) * growth_progress * severity_factor).min(1.2)
    };

    // 3. Canal blocks: Visible mulai tahun ke-2 untuk zona dengan keparahan High / ModerateHigh
    let canal_blocks_visible =
        request.year >= 2 && matches!(&zone.severity, Severity::High | Severity::ModerateHigh);

    // 4. Restored tree count: Dihitung berdasarkan luas area (area_ha) dan tahun
    let restored_tree_count = if request.year == 0 {
        0
    } else {
        let density_per_ha = 400.0; // estimasi bibit per hektar
        let progress = 1.0 - (-0.25 * year).exp();
        (zone.area_ha * density_per_ha * progress * 0.75).round() as u32
    };

    // 5. Canopy recovery percent: Model asimtotik (maksimal mendekati 90-95%)
    let canopy_recovery_percent = if request.year == 0 {
        5.0
    } else {
        let max_canopy = 92.0;
        (max_canopy * (1.0 - (-0.22 * year * severity_factor).exp()))
            .min(max_canopy)
            .round()
    };

    // 6. Carbon sequestration (t CO2e / ha): Dipengaruhi kedalaman gambut dan tahun
    let carbon_sequestration_t_per_ha = if request.year == 0 {
        0.0
    } else {
        let carbon_capacity = peat_depth * 4.5; // Gambut lebih dalam menyimpan potensi lebih besar
        (carbon_capacity * (1.0 - (-0.2 * year).exp())).min(carbon_capacity)
    };

    // 7. Water table cm (TMAT): Pemulihan muka air dipengaruhi oleh jarak kanal dan adanya canal blocking
    let water_table_cm = zone.water_table_cm.map(|wt| {
        if request.year == 0 {
            wt
        } else {
            // Jika ada sekat kanal (mulai tahun 2), air naik lebih stabil mendekati ambang ideal (-40 cm)
            let blocking_bonus = if canal_blocks_visible { 18.0 } else { 5.0 };
            let distance_penalty = (canal_dist / 1000.0).min(2.0); // Semakin jauh dari kanal, pemulihan sedikit melambat
            let improvement = (year * (blocking_bonus / distance_penalty)).min(45.0);
            (wt + improvement).min(-30.0) // Batas optimal konservasi gambut
        }
    });

    Ok(Json(ScenarioResponse {
        zone_id: request.zone_id,
        year: request.year,
        burn_scar_opacity,
        vegetation_scale,
        canal_blocks_visible,
        restored_tree_count,
        canopy_recovery_percent,
        carbon_sequestration_t_per_ha,
        water_table_cm,
    }))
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
