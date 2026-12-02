use reforest_backend::{
    config::Config,
    models::ImportParams,
    repository::{PostgresZoneRepository, ZoneRepository},
};
use std::env;
use std::path::Path;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    dotenvy::dotenv().ok();
    let config = Config::from_env()?;
    let database_url = config
        .database_url
        .expect("DATABASE_URL harus diatur untuk CLI import");

    let args: Vec<String> = env::args().collect();
    if args.len() < 2 {
        eprintln!("Penggunaan: import-burn-events <file.geojson|file.csv> [--zone-target-ha N] [--zone-min-ha N] [--zone-max-per-event N] [--zones-mode grid|event]");
        std::process::exit(1);
    }

    let filepath = &args[1];
    let path = Path::new(filepath);
    if !path.exists() {
        eprintln!("File tidak ditemukan: {filepath}");
        std::process::exit(1);
    }

    let filename = path.file_name().unwrap().to_string_lossy().to_string();
    let data = tokio::fs::read(path).await?;

    let mut params = ImportParams::default();
    let mut i = 2;
    while i < args.len() {
        match args[i].as_str() {
            "--zone-target-ha" => {
                if i + 1 < args.len() {
                    params.zone_target_ha = args[i + 1].parse().ok();
                    i += 1;
                }
            }
            "--zone-min-ha" => {
                if i + 1 < args.len() {
                    params.zone_min_ha = args[i + 1].parse().ok();
                    i += 1;
                }
            }
            "--zone-max-per-event" => {
                if i + 1 < args.len() {
                    params.zone_max_per_event = args[i + 1].parse().ok();
                    i += 1;
                }
            }
            "--zones-mode" => {
                if i + 1 < args.len() {
                    params.zones_mode = Some(args[i + 1].clone());
                    i += 1;
                }
            }
            _ => {}
        }
        i += 1;
    }

    println!("Menghubungkan ke database...");
    let repo = PostgresZoneRepository::connect(&database_url).await?;

    println!("Memulai impor file: {filename}...");
    let batch_id = repo
        .import_burn_events_file(filename, &data, params)
        .await?;
    println!("Impor selesai! Batch ID: {batch_id}");

    let batch = repo.get_import_batch(batch_id).await?.unwrap();
    println!("Status: {}", batch.status);
    println!(
        "Total baris: {}, Berhasil: {}, Ditolak: {}",
        batch.rows_total, batch.rows_ok, batch.rows_rejected
    );

    Ok(())
}
