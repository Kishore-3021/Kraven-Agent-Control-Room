use std::fs;
use std::str::FromStr;
use std::time::Duration;

use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous};
use sqlx::SqlitePool;

use crate::config::AppConfig;

pub async fn init_database(config: &AppConfig) -> Result<SqlitePool, sqlx::Error> {
    let _ = fs::create_dir_all(&config.data_dir);
    let _ = fs::create_dir_all(&config.workspaces_dir);
    let _ = fs::create_dir_all(&config.artifacts_dir);

    let connect_options = SqliteConnectOptions::from_str(&config.database_url)?
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal)
        .synchronous(SqliteSynchronous::Normal)
        .foreign_keys(true)
        .busy_timeout(Duration::from_secs(5));

    let pool = SqlitePoolOptions::new()
        .max_connections(8)
        .acquire_timeout(Duration::from_secs(10))
        .connect_with(connect_options)
        .await?;

    sqlx::migrate!("./migrations").run(&pool).await?;

    // Synchronize runtime Ollama base URL & default models from .env on initial boot if still default
    sqlx::query(
        "UPDATE provider_configs
         SET base_url = ?1,
             default_builder_model = ?2,
             default_reviewer_model = ?3,
             max_concurrency = ?4
         WHERE provider = 'ollama' AND last_health_checked_at IS NULL",
    )
    .bind(&config.ollama_base_url)
    .bind(&config.ollama_default_builder_model)
    .bind(&config.ollama_default_reviewer_model)
    .bind(config.ollama_max_concurrent_requests as i64)
    .execute(&pool)
    .await?;

    Ok(pool)
}
