use tokio::net::TcpListener;
use tokio_util::sync::CancellationToken;
use tracing::info;
use tracing_subscriber::EnvFilter;

use control_plane::api::{build_router, AppState};
use control_plane::config::AppConfig;
use control_plane::database::init_database;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let config = AppConfig::from_env()?;
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("control_plane=info,tower_http=info")),
        )
        .init();

    let pool = init_database(&config).await?;
    info!("SQLite WAL database and 12-table schema initialized");

    let state = AppState::new(pool, config.clone());
    let cancel_token = CancellationToken::new();
    state
        .orchestrator
        .spawn_background_loops(cancel_token.clone());

    let app = build_router(state);
    let addr = format!("{}:{}", config.host, config.port);
    let listener = TcpListener::bind(&addr).await?;
    info!(address = %addr, "Hybrid AI Agent Control Room — Rust Control Plane listening");

    axum::serve(listener, app)
        .with_graceful_shutdown(async move {
            let _ = tokio::signal::ctrl_c().await;
            info!("Shutdown signal received; stopping background workers");
            cancel_token.cancel();
        })
        .await?;

    Ok(())
}
