use chrono::Utc;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::fs;

use crate::{
    error::AppError,
    repository::ZoneRepository,
    routes::{monitoring, scenarios, zones},
    services::recommendations::recommendation,
};

async fn write_static_file(
    out_path: &Path,
    rel_path: &str,
    content: &[u8],
    files_manifest: &mut serde_json::Map<String, Value>,
    total_bytes: &mut u64,
    file_count: &mut u64,
) -> Result<(), Box<dyn std::error::Error>> {
    let full_path = out_path.join(rel_path);
    if let Some(parent) = full_path.parent() {
        fs::create_dir_all(parent).await?;
    }
    let tmp_path = full_path.with_extension("tmp");
    fs::write(&tmp_path, content).await?;
    fs::rename(&tmp_path, &full_path).await?;

    let size = content.len() as u64;
    *total_bytes += size;
    *file_count += 1;

    let mut hasher = Sha256::new();
    hasher.update(content);
    let hash = format!("{:x}", hasher.finalize());

    files_manifest.insert(
        rel_path.to_owned(),
        json!({
            "path": rel_path,
            "size_bytes": size,
            "sha256": hash,
        }),
    );
    Ok(())
}

async fn remove_static_file(
    out_path: &Path,
    rel_path: &str,
) -> Result<(), Box<dyn std::error::Error>> {
    match fs::remove_file(out_path.join(rel_path)).await {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.into()),
    }
}

async fn load_terrain_heatmaps() -> Result<Vec<(String, Value)>, Box<dyn std::error::Error>> {
    let data_dir = std::env::var_os("TERRAIN_DATA_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("data/terrain"));
    let manifest = match fs::read(data_dir.join("manifest.json")).await {
        Ok(content) => serde_json::from_slice::<Value>(&content)?,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error.into()),
    };
    let mut heatmaps = Vec::new();
    if let Some(zones) = manifest.get("zones").and_then(Value::as_object) {
        for (zone_id, filename) in zones {
            if !zone_id
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
            {
                continue;
            }
            let expected_filename = format!("elevation_{zone_id}.json");
            if filename.as_str() != Some(expected_filename.as_str()) {
                continue;
            }
            let content = fs::read(data_dir.join(expected_filename)).await?;
            heatmaps.push((zone_id.clone(), serde_json::from_slice(&content)?));
        }
    }
    Ok(heatmaps)
}

pub async fn generate_static(
    repo: Arc<dyn ZoneRepository>,
    out_dir: &str,
    format: &str,
) -> Result<(), Box<dyn std::error::Error>> {
    let start_time = std::time::Instant::now();
    let out_path = Path::new(out_dir);
    let api_path = out_path.join("api");

    fs::create_dir_all(&api_path).await?;

    let mut files_manifest = serde_json::Map::new();
    let mut file_count = 0;
    let mut total_bytes = 0;

    let zones = repo.list_zones().await?;
    let burn_evs = repo.list_burn_events().await?;
    let terrain_heatmaps = load_terrain_heatmaps().await?;

    if format == "bundle" {
        let mut bundle_data = serde_json::Map::new();

        let zones_json = serde_json::to_vec_pretty(&json!({
            "type": "FeatureCollection",
            "features": zones.iter().cloned().map(zones::feature).collect::<Vec<_>>()
        }))?;
        bundle_data.insert(
            "/api/zones".to_owned(),
            serde_json::from_slice(&zones_json)?,
        );

        let mut zones_detail = serde_json::Map::new();
        let mut monitoring_map = serde_json::Map::new();
        let mut recommendation_map = serde_json::Map::new();
        let mut scenarios_map = serde_json::Map::new();
        let mut predictions_map = serde_json::Map::new();

        for z in &zones {
            zones_detail.insert(z.id.clone(), json!(z));
            predictions_map.insert(z.id.clone(), repo.get_zone_predictions(&z.id).await?);
            let mon = monitoring::compute_monitoring_response(z, repo.as_ref()).await?;
            monitoring_map.insert(z.id.clone(), json!(mon));
            let rec = recommendation(z);
            recommendation_map.insert(z.id.clone(), json!(rec));

            let mut zone_scenarios = serde_json::Map::new();
            for year in 0..=10 {
                let sc = scenarios::compute_scenario_response(z, year)?;
                zone_scenarios.insert(year.to_string(), json!(sc));
            }
            scenarios_map.insert(z.id.clone(), Value::Object(zone_scenarios));
        }

        bundle_data.insert("/api/zones_detail".to_owned(), Value::Object(zones_detail));
        bundle_data.insert("/api/monitoring".to_owned(), Value::Object(monitoring_map));
        bundle_data.insert(
            "/api/recommendation".to_owned(),
            Value::Object(recommendation_map),
        );
        bundle_data.insert("/api/scenarios".to_owned(), Value::Object(scenarios_map));
        bundle_data.insert(
            "/api/zones/predictions".to_owned(),
            Value::Object(predictions_map),
        );

        let model_meta = repo.get_model_metadata().await?;
        bundle_data.insert("/api/model/metadata".to_owned(), model_meta);
        bundle_data.insert("/api/model/runs".to_owned(), repo.get_model_runs().await?);
        bundle_data.insert(
            "/api/severity-contours".to_owned(),
            repo.get_severity_contours(None).await?,
        );
        bundle_data.insert(
            "/api/hotspots".to_owned(),
            repo.get_hotspots(None, None, 1000).await?,
        );
        bundle_data.insert(
            "/api/burned-area-reference".to_owned(),
            repo.get_burned_area_reference(1000).await?,
        );

        match repo.get_contributions().await {
            Ok(contributions) => {
                bundle_data.insert("/api/contributions".to_owned(), contributions);
            }
            Err(AppError::ContributionsNotFound) => {
                remove_static_file(out_path, "api/contributions.json").await?;
            }
            Err(error) => return Err(error.into()),
        }

        bundle_data.insert("/api/burn-events".to_owned(), json!(burn_evs));
        for ev in &burn_evs {
            if let Some(detail) = repo.get_burn_event(&ev.id).await? {
                bundle_data.insert(format!("/api/burn-events/{}", ev.id), json!(detail));
            }
            let ev_zones = repo.get_burn_event_zones(&ev.id).await?;
            let ev_zones_fc = json!({
                "type": "FeatureCollection",
                "features": ev_zones.into_iter().map(zones::feature).collect::<Vec<_>>()
            });
            bundle_data.insert(format!("/api/burn-events/{}/zones", ev.id), ev_zones_fc);
        }

        for layer_id in &["rgb", "dnbr", "priority"] {
            let layer_info = match *layer_id {
                "rgb" => {
                    json!({"id": "rgb", "name": "True color satellite imagery", "crs": "EPSG:4326"})
                }
                "dnbr" => json!({"id": "dnbr", "name": "Burn severity dNBR", "crs": "EPSG:4326"}),
                "priority" => {
                    json!({"id": "priority", "name": "Restoration priority", "crs": "EPSG:4326"})
                }
                _ => json!({}),
            };
            bundle_data.insert(format!("/api/layers/{}", layer_id), layer_info);
        }

        for (zone_id, heatmap) in &terrain_heatmaps {
            bundle_data.insert(format!("/api/terrain/{zone_id}/elevation"), heatmap.clone());
        }

        let bundle_bytes = serde_json::to_vec_pretty(&Value::Object(bundle_data))?;
        write_static_file(
            out_path,
            "api/data.json",
            &bundle_bytes,
            &mut files_manifest,
            &mut total_bytes,
            &mut file_count,
        )
        .await?;
    } else {
        // Tree format
        let zones_fc = json!({
            "type": "FeatureCollection",
            "features": zones.iter().cloned().map(zones::feature).collect::<Vec<_>>()
        });
        let zones_bytes = serde_json::to_vec_pretty(&zones_fc)?;
        write_static_file(
            out_path,
            "api/zones.json",
            &zones_bytes,
            &mut files_manifest,
            &mut total_bytes,
            &mut file_count,
        )
        .await?;

        for z in &zones {
            let zone_bytes = serde_json::to_vec_pretty(z)?;
            write_static_file(
                out_path,
                &format!("api/zones/{}.json", z.id),
                &zone_bytes,
                &mut files_manifest,
                &mut total_bytes,
                &mut file_count,
            )
            .await?;

            let predictions = repo.get_zone_predictions(&z.id).await?;
            let predictions_bytes = serde_json::to_vec_pretty(&predictions)?;
            write_static_file(
                out_path,
                &format!("api/zones/{}/predictions.json", z.id),
                &predictions_bytes,
                &mut files_manifest,
                &mut total_bytes,
                &mut file_count,
            )
            .await?;

            let mon = monitoring::compute_monitoring_response(z, repo.as_ref()).await?;
            let mon_bytes = serde_json::to_vec_pretty(&mon)?;
            write_static_file(
                out_path,
                &format!("api/zones/{}/monitoring.json", z.id),
                &mon_bytes,
                &mut files_manifest,
                &mut total_bytes,
                &mut file_count,
            )
            .await?;

            let rec = recommendation(z);
            let rec_bytes = serde_json::to_vec_pretty(&rec)?;
            write_static_file(
                out_path,
                &format!("api/zones/{}/recommendation.json", z.id),
                &rec_bytes,
                &mut files_manifest,
                &mut total_bytes,
                &mut file_count,
            )
            .await?;

            for year in 0..=10 {
                let sc = scenarios::compute_scenario_response(z, year)?;
                let sc_bytes = serde_json::to_vec_pretty(&sc)?;
                write_static_file(
                    out_path,
                    &format!("api/scenarios/{}/{}.json", z.id, year),
                    &sc_bytes,
                    &mut files_manifest,
                    &mut total_bytes,
                    &mut file_count,
                )
                .await?;
            }
        }

        let model_meta = repo.get_model_metadata().await?;
        let meta_bytes = serde_json::to_vec_pretty(&model_meta)?;
        write_static_file(
            out_path,
            "api/model/metadata.json",
            &meta_bytes,
            &mut files_manifest,
            &mut total_bytes,
            &mut file_count,
        )
        .await?;

        for (rel_path, content) in [
            ("api/model/runs.json", repo.get_model_runs().await?),
            (
                "api/severity-contours.json",
                repo.get_severity_contours(None).await?,
            ),
            (
                "api/hotspots.json",
                repo.get_hotspots(None, None, 1000).await?,
            ),
            (
                "api/burned-area-reference.json",
                repo.get_burned_area_reference(1000).await?,
            ),
        ] {
            let bytes = serde_json::to_vec_pretty(&content)?;
            write_static_file(
                out_path,
                rel_path,
                &bytes,
                &mut files_manifest,
                &mut total_bytes,
                &mut file_count,
            )
            .await?;
        }

        match repo.get_contributions().await {
            Ok(contributions) => {
                let contributions_bytes = serde_json::to_vec_pretty(&contributions)?;
                write_static_file(
                    out_path,
                    "api/contributions.json",
                    &contributions_bytes,
                    &mut files_manifest,
                    &mut total_bytes,
                    &mut file_count,
                )
                .await?;
            }
            Err(AppError::ContributionsNotFound) => {
                remove_static_file(out_path, "api/contributions.json").await?;
            }
            Err(error) => return Err(error.into()),
        }

        let burn_bytes = serde_json::to_vec_pretty(&burn_evs)?;
        write_static_file(
            out_path,
            "api/burn-events.json",
            &burn_bytes,
            &mut files_manifest,
            &mut total_bytes,
            &mut file_count,
        )
        .await?;

        for ev in &burn_evs {
            if let Some(detail) = repo.get_burn_event(&ev.id).await? {
                let detail_bytes = serde_json::to_vec_pretty(&detail)?;
                write_static_file(
                    out_path,
                    &format!("api/burn-events/{}.json", ev.id),
                    &detail_bytes,
                    &mut files_manifest,
                    &mut total_bytes,
                    &mut file_count,
                )
                .await?;
            }
            let ev_zones = repo.get_burn_event_zones(&ev.id).await?;
            let ev_zones_fc = json!({
                "type": "FeatureCollection",
                "features": ev_zones.into_iter().map(zones::feature).collect::<Vec<_>>()
            });
            let ev_zones_bytes = serde_json::to_vec_pretty(&ev_zones_fc)?;
            write_static_file(
                out_path,
                &format!("api/burn-events/{}/zones.json", ev.id),
                &ev_zones_bytes,
                &mut files_manifest,
                &mut total_bytes,
                &mut file_count,
            )
            .await?;
        }

        for layer_id in &["rgb", "dnbr", "priority"] {
            let layer_info = match *layer_id {
                "rgb" => {
                    json!({"id": "rgb", "name": "True color satellite imagery", "crs": "EPSG:4326"})
                }
                "dnbr" => json!({"id": "dnbr", "name": "Burn severity dNBR", "crs": "EPSG:4326"}),
                "priority" => {
                    json!({"id": "priority", "name": "Restoration priority", "crs": "EPSG:4326"})
                }
                _ => json!({}),
            };
            let layer_bytes = serde_json::to_vec_pretty(&layer_info)?;
            write_static_file(
                out_path,
                &format!("api/layers/{}.json", layer_id),
                &layer_bytes,
                &mut files_manifest,
                &mut total_bytes,
                &mut file_count,
            )
            .await?;
        }
    }

    for (zone_id, heatmap) in &terrain_heatmaps {
        let heatmap_bytes = serde_json::to_vec_pretty(heatmap)?;
        write_static_file(
            out_path,
            &format!("api/terrain/{zone_id}/elevation.json"),
            &heatmap_bytes,
            &mut files_manifest,
            &mut total_bytes,
            &mut file_count,
        )
        .await?;
    }

    let manifest = json!({
        "schema_version": "1.0",
        "generated_at": Utc::now().to_rfc3339(),
        "format": format,
        "files": files_manifest,
    });
    let manifest_bytes = serde_json::to_vec_pretty(&manifest)?;
    let manifest_path = out_path.join("manifest.json");
    let manifest_tmp = manifest_path.with_extension("tmp");
    fs::write(&manifest_tmp, &manifest_bytes).await?;
    fs::rename(&manifest_tmp, &manifest_path).await?;

    let duration = start_time.elapsed();
    tracing::info!(
        files_generated = file_count,
        total_bytes = total_bytes,
        elapsed_ms = duration.as_millis(),
        "static export completed successfully"
    );

    Ok(())
}
