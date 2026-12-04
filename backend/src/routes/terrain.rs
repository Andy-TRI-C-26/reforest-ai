use std::path::{Path as FsPath, PathBuf};

use axum::{extract::Path, Json};
use serde_json::Value;
use tokio::fs;

use crate::error::AppError;

fn terrain_data_dir() -> PathBuf {
    std::env::var_os("TERRAIN_DATA_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("data/terrain"))
}

pub async fn elevation_heatmap(Path(zone_id): Path<String>) -> Result<Json<Value>, AppError> {
    read_elevation_heatmap(&terrain_data_dir(), &zone_id)
        .await
        .map(Json)
}

async fn read_elevation_heatmap(data_dir: &FsPath, zone_id: &str) -> Result<Value, AppError> {
    if !zone_id
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
    {
        return Err(AppError::TerrainNotFound);
    }

    let manifest = fs::read(data_dir.join("manifest.json"))
        .await
        .map_err(|error| {
            if error.kind() == std::io::ErrorKind::NotFound {
                AppError::TerrainNotFound
            } else {
                tracing::error!(%error, "failed to read terrain heatmap manifest");
                AppError::Internal
            }
        })?;
    let manifest: Value = serde_json::from_slice(&manifest).map_err(|error| {
        tracing::error!(%error, "invalid terrain heatmap manifest");
        AppError::Internal
    })?;
    let expected_filename = format!("elevation_{zone_id}.json");
    let indexed_filename = manifest
        .get("zones")
        .and_then(Value::as_object)
        .and_then(|zones| zones.get(zone_id))
        .and_then(Value::as_str);
    if indexed_filename != Some(expected_filename.as_str()) {
        return Err(AppError::TerrainNotFound);
    }

    let data = fs::read(data_dir.join(expected_filename))
        .await
        .map_err(|error| {
            if error.kind() == std::io::ErrorKind::NotFound {
                AppError::TerrainNotFound
            } else {
                tracing::error!(%error, %zone_id, "failed to read terrain heatmap");
                AppError::Internal
            }
        })?;
    let heatmap: Value = serde_json::from_slice(&data).map_err(|error| {
        tracing::error!(%error, %zone_id, "invalid terrain heatmap");
        AppError::Internal
    })?;
    Ok(heatmap)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn reads_only_heatmaps_listed_in_the_manifest() {
        let directory =
            std::env::temp_dir().join(format!("reforest-terrain-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&directory).await.unwrap();
        fs::write(
            directory.join("manifest.json"),
            r#"{"schema_version":1,"zones":{"ZONE-01":"elevation_ZONE-01.json"}}"#,
        )
        .await
        .unwrap();
        fs::write(
            directory.join("elevation_ZONE-01.json"),
            r#"{"zone_id":"ZONE-01","values":[[1,2]]}"#,
        )
        .await
        .unwrap();

        let result = read_elevation_heatmap(&directory, "ZONE-01").await.unwrap();
        assert_eq!(result["values"], serde_json::json!([[1, 2]]));
        assert!(matches!(
            read_elevation_heatmap(&directory, "../outside").await,
            Err(AppError::TerrainNotFound)
        ));

        fs::remove_dir_all(directory).await.unwrap();
    }
}
