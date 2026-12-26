use std::env;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone)]
pub struct AppConfig {
    pub host: String,
    pub port: u16,
    pub cors_origin: String,
    pub agent_runtime_url: String,
    pub internal_token: String,
    pub database_url: String,
    pub repo_root: PathBuf,
    pub data_dir: PathBuf,
    pub workspaces_dir: PathBuf,
    pub artifacts_dir: PathBuf,
    pub gemini_api_key_configured: bool,
    pub gemini_default_model: String,
    pub gemini_fast_model: String,
    pub ollama_base_url: String,
    pub ollama_default_builder_model: String,
    pub ollama_default_reviewer_model: String,
    pub ollama_max_concurrent_requests: usize,
    pub default_max_revisions: i64,
    pub absolute_max_revisions: i64,
    pub default_max_agent_turns: i64,
    pub default_task_timeout_seconds: i64,
    pub require_approval_for_merge: bool,
}

impl AppConfig {
    pub fn from_env() -> Result<Self, String> {
        let repo_root = Self::detect_repo_root();
        let env_file = repo_root.join(".env");
        if env_file.exists() {
            let _ = dotenvy::from_path(&env_file);
        } else {
            let _ = dotenvy::dotenv();
        }

        let host = env::var("CONTROL_PLANE_HOST").unwrap_or_else(|_| "127.0.0.1".to_string());
        let port = env::var("CONTROL_PLANE_PORT")
            .ok()
            .and_then(|v| v.parse::<u16>().ok())
            .unwrap_or(8080);
        let cors_origin = env::var("CONTROL_PLANE_CORS_ORIGIN")
            .unwrap_or_else(|_| "http://127.0.0.1:5173".to_string());
        let agent_runtime_url =
            env::var("AGENT_RUNTIME_URL").unwrap_or_else(|_| "http://127.0.0.1:8090".to_string());
        let internal_token = env::var("CONTROL_PLANE_INTERNAL_TOKEN")
            .unwrap_or_else(|_| "dev-change-me-32-byte-minimum-internal-secret-token".to_string());
        if internal_token.trim().len() < 16 {
            return Err("CONTROL_PLANE_INTERNAL_TOKEN must be at least 16 characters".to_string());
        }

        let data_dir = Self::resolve_path(
            &repo_root,
            &env::var("DATA_DIR").unwrap_or_else(|_| "./data".to_string()),
        );
        let workspaces_dir = Self::resolve_path(
            &repo_root,
            &env::var("WORKSPACES_DIR").unwrap_or_else(|_| "./data/workspaces".to_string()),
        );
        let artifacts_dir = Self::resolve_path(
            &repo_root,
            &env::var("ARTIFACTS_DIR").unwrap_or_else(|_| "./data/artifacts".to_string()),
        );

        let database_url = match env::var("DATABASE_URL") {
            Ok(url) if !url.trim().is_empty() && !url.starts_with("sqlite://data/") => url,
            _ => {
                let db_path = data_dir.join("control_room.db");
                let normalized = db_path.to_string_lossy().replace('\\', "/");
                format!("sqlite://{normalized}?mode=rwc")
            }
        };

        let gemini_api_key_configured = env::var("GEMINI_API_KEY")
            .map(|k| !k.trim().is_empty())
            .unwrap_or(false);

        Ok(Self {
            host,
            port,
            cors_origin,
            agent_runtime_url,
            internal_token,
            database_url,
            repo_root,
            data_dir,
            workspaces_dir,
            artifacts_dir,
            gemini_api_key_configured,
            gemini_default_model: env::var("GEMINI_DEFAULT_MODEL")
                .unwrap_or_else(|_| "gemini-2.5-pro".to_string()),
            gemini_fast_model: env::var("GEMINI_FAST_MODEL")
                .unwrap_or_else(|_| "gemini-2.5-flash".to_string()),
            ollama_base_url: env::var("OLLAMA_BASE_URL")
                .unwrap_or_else(|_| "http://127.0.0.1:11434".to_string()),
            ollama_default_builder_model: env::var("OLLAMA_DEFAULT_BUILDER_MODEL")
                .unwrap_or_else(|_| "qwen2.5-coder:7b".to_string()),
            ollama_default_reviewer_model: env::var("OLLAMA_DEFAULT_REVIEWER_MODEL")
                .unwrap_or_else(|_| "qwen3.5:4b".to_string()),
            ollama_max_concurrent_requests: env::var("OLLAMA_MAX_CONCURRENT_REQUESTS")
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(1),
            default_max_revisions: env::var("DEFAULT_MAX_REVISIONS")
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(2),
            absolute_max_revisions: env::var("ABSOLUTE_MAX_REVISIONS")
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(5),
            default_max_agent_turns: env::var("DEFAULT_MAX_AGENT_TURNS")
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(12),
            default_task_timeout_seconds: env::var("DEFAULT_TASK_TIMEOUT_SECONDS")
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(300),
            require_approval_for_merge: env::var("REQUIRE_APPROVAL_FOR_MERGE")
                .map(|v| v.eq_ignore_ascii_case("true") || v == "1")
                .unwrap_or(true),
        })
    }

    fn detect_repo_root() -> PathBuf {
        let cwd = env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
        if cwd.join("packages").join("contracts").exists() {
            return cwd;
        }
        if let Some(parent) = cwd.parent().and_then(|p| p.parent()) {
            if parent.join("packages").join("contracts").exists() {
                return parent.to_path_buf();
            }
        }
        cwd
    }

    fn resolve_path(base: &Path, raw: &str) -> PathBuf {
        let p = PathBuf::from(raw);
        if p.is_absolute() {
            p
        } else {
            base.join(p)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loads_default_config_safely() {
        let cfg = AppConfig::from_env().expect("config should load");
        assert_eq!(cfg.host, "127.0.0.1");
        assert!(cfg.internal_token.len() >= 16);
    }
}
