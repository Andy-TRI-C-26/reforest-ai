use std::{net::SocketAddr, sync::Arc};

use reforest_backend::{
    app_with_origins, app_with_origins_and_static,
    config::Config,
    repository::{MockZoneRepository, PostgresZoneRepository, ZoneRepository},
    services::static_export::generate_static,
};
use tokio::net::TcpListener;
use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    dotenvy::dotenv().ok();
    let config = Config::from_env()?;
    tracing_subscriber::registry()
        .with(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| config.log_filter.clone().into()),
        )
        .with(tracing_subscriber::fmt::layer())
        .init();

    let args: Vec<String> = std::env::args().collect();
    let generate_static_flag = args.iter().any(|arg| arg == "--generate-static");

    let (repository, pg_repo): (Arc<dyn ZoneRepository>, Option<PostgresZoneRepository>) =
        match &config.database_url {
            Some(database_url) => {
                let pg = PostgresZoneRepository::connect(database_url).await?;
                tracing::info!("connected to PostgreSQL/PostGIS repository");
                (Arc::new(pg.clone()), Some(pg))
            }
            None => {
                tracing::warn!("DATABASE_URL not set; falling back to MockZoneRepository");
                let mock = MockZoneRepository::new().map_err(std::io::Error::other)?;
                (Arc::new(mock), None)
            }
        };

    if generate_static_flag {
        let mut static_out = "./static-export".to_string();
        let mut static_format = "tree".to_string();

        let mut i = 1;
        while i < args.len() {
            if args[i] == "--static-out" && i + 1 < args.len() {
                static_out = args[i + 1].clone();
                i += 2;
            } else if args[i] == "--static-format" && i + 1 < args.len() {
                static_format = args[i + 1].clone();
                i += 2;
            } else {
                i += 1;
            }
        }

        tracing::info!(out = %static_out, format = %static_format, "starting static export generation");
        match generate_static(repository, &static_out, &static_format).await {
            Ok(()) => {
                println!("Static export successfully generated at '{}'", static_out);
                if let Some(pg) = pg_repo {
                    pg.close().await;
                }
                std::process::exit(0);
            }
            Err(err) => {
                eprintln!("Static export failed: {}", err);
                if let Some(pg) = pg_repo {
                    pg.close().await;
                }
                std::process::exit(1);
            }
        }
    }

    let address: SocketAddr = format!("{}:{}", config.host, config.port).parse()?;
    let listener = TcpListener::bind(address).await?;
    tracing::info!(%address, "reforest backend listening");

    let app = match &config.static_dir {
        Some(static_dir) => {
            app_with_origins_and_static(repository, &config.cors_origins, static_dir)
        }
        None => app_with_origins(repository, &config.cors_origins),
    };

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await?;

    if let Some(pg) = pg_repo {
        pg.close().await;
    }

    Ok(())
}

async fn shutdown_signal() {
    let _ = tokio::signal::ctrl_c().await;
}
