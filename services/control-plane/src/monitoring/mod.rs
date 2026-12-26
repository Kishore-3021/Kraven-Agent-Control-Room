use std::sync::Arc;
use std::time::Duration;

use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::SqlitePool;
use sysinfo::System;
use tokio::sync::RwLock;

use crate::config::AppConfig;
use crate::models::ModelService;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HostResources {
    pub cpu_usage_percent: f32,
    pub memory_used_mb: u64,
    pub memory_total_mb: u64,
    pub memory_usage_percent: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuntimeHealthCache {
    pub runtime_status: String,
    pub runtime_detail: Value,
    pub ollama_available_models: Vec<Value>,
    pub ollama_loaded_models: Vec<Value>,
    pub checked_at: Option<String>,
}

impl Default for RuntimeHealthCache {
    fn default() -> Self {
        Self {
            runtime_status: "unknown".to_string(),
            runtime_detail: serde_json::json!({}),
            ollama_available_models: Vec::new(),
            ollama_loaded_models: Vec::new(),
            checked_at: None,
        }
    }
}

#[derive(Clone)]
pub struct MonitoringService {
    pool: SqlitePool,
    config: AppConfig,
    models: ModelService,
    http: reqwest::Client,
    cache: Arc<RwLock<RuntimeHealthCache>>,
}

impl MonitoringService {
    pub fn new(pool: SqlitePool, config: AppConfig, models: ModelService) -> Self {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(5))
            .build()
            .expect("reqwest client");
        Self {
            pool,
            config,
            models,
            http,
            cache: Arc::new(RwLock::new(RuntimeHealthCache::default())),
        }
    }

    pub fn sample_host_resources(&self) -> HostResources {
        let mut sys = System::new();
        sys.refresh_memory();
        sys.refresh_cpu_usage();
        let total_mb = sys.total_memory() / (1024 * 1024);
        let used_mb = sys.used_memory() / (1024 * 1024);
        let mem_pct = if total_mb > 0 {
            ((used_mb as f32 / total_mb as f32) * 1000.0).round() / 10.0
        } else {
            0.0
        };
        let cpu_pct = (sys.global_cpu_usage() * 10.0).round() / 10.0;
        HostResources {
            cpu_usage_percent: cpu_pct,
            memory_used_mb: used_mb,
            memory_total_mb: total_mb,
            memory_usage_percent: mem_pct,
        }
    }

    pub async fn probe_dependencies(&self) -> RuntimeHealthCache {
        let now = Utc::now().to_rfc3339();

        // 1. Probe Python Agent Runtime
        let runtime_url = format!("{}/internal/v1/health", self.config.agent_runtime_url);
        let (runtime_status, runtime_detail) = match self
            .http
            .get(&runtime_url)
            .header("X-Internal-Token", &self.config.internal_token)
            .send()
            .await
        {
            Ok(resp) if resp.status().is_success() => {
                let json: Value = resp.json().await.unwrap_or_else(|_| serde_json::json!({}));
                ("healthy".to_string(), json)
            }
            Ok(resp) => (
                "degraded".to_string(),
                serde_json::json!({ "http_status": resp.status().as_u16() }),
            ),
            Err(e) => (
                "offline".to_string(),
                serde_json::json!({ "error": e.to_string() }),
            ),
        };

        // 2. Probe Ollama directly (or via runtime) so dashboard shows real Ollama status even if Python is restarting
        let provider_cfgs = self
            .models
            .list_provider_configs()
            .await
            .unwrap_or_default();
        let ollama_base = provider_cfgs
            .iter()
            .find(|p| p.provider == "ollama")
            .and_then(|p| p.base_url.clone())
            .unwrap_or_else(|| self.config.ollama_base_url.clone());

        let mut available_models = Vec::new();
        let mut loaded_models = Vec::new();
        let ollama_status = match self
            .http
            .get(format!("{}/api/tags", ollama_base.trim_end_matches('/')))
            .send()
            .await
        {
            Ok(resp) if resp.status().is_success() => {
                if let Ok(body) = resp.json::<Value>().await {
                    if let Some(arr) = body.get("models").and_then(|m| m.as_array()) {
                        for m in arr {
                            available_models.push(serde_json::json!({
                                "name": m.get("name").and_then(|v| v.as_str()).unwrap_or("unknown"),
                                "size_bytes": m.get("size").and_then(|v| v.as_i64()).unwrap_or(0),
                                "parameter_size": m.pointer("/details/parameter_size").and_then(|v| v.as_str()),
                                "quantization_level": m.pointer("/details/quantization_level").and_then(|v| v.as_str()),
                            }));
                        }
                    }
                }
                if let Ok(ps_resp) = self
                    .http
                    .get(format!("{}/api/ps", ollama_base.trim_end_matches('/')))
                    .send()
                    .await
                {
                    if let Ok(ps_body) = ps_resp.json::<Value>().await {
                        if let Some(arr) = ps_body.get("models").and_then(|m| m.as_array()) {
                            for m in arr {
                                loaded_models.push(serde_json::json!({
                                    "name": m.get("name").and_then(|v| v.as_str()).unwrap_or("unknown"),
                                    "size_vram_bytes": m.get("size_vram").and_then(|v| v.as_i64()).unwrap_or(0),
                                    "size_bytes": m.get("size").and_then(|v| v.as_i64()).unwrap_or(0),
                                }));
                            }
                        }
                    }
                }
                "healthy"
            }
            _ => "offline",
        };

        let _ = self
            .models
            .update_provider_health(
                "ollama",
                ollama_status,
                &serde_json::json!({
                    "available_count": available_models.len(),
                    "loaded_models": loaded_models,
                }),
            )
            .await;

        let gemini_status = if self.models.gemini_configured() {
            "healthy"
        } else {
            "unconfigured"
        };
        let _ = self
            .models
            .update_provider_health(
                "gemini",
                gemini_status,
                &serde_json::json!({
                    "configured": self.models.gemini_configured(),
                }),
            )
            .await;

        let snapshot = RuntimeHealthCache {
            runtime_status,
            runtime_detail,
            ollama_available_models: available_models,
            ollama_loaded_models: loaded_models,
            checked_at: Some(now),
        };
        *self.cache.write().await = snapshot.clone();
        snapshot
    }

    pub async fn get_health_snapshot(&self) -> Value {
        let db_ok = sqlx::query_scalar::<_, i64>("SELECT 1")
            .fetch_one(&self.pool)
            .await
            .is_ok();

        let cached = {
            let guard = self.cache.read().await;
            guard.clone()
        };
        let snapshot = if cached.checked_at.is_none() {
            self.probe_dependencies().await
        } else {
            cached
        };

        let providers = self
            .models
            .list_provider_configs()
            .await
            .unwrap_or_default();
        let gemini_cfg = providers.iter().find(|p| p.provider == "gemini");
        let ollama_cfg = providers.iter().find(|p| p.provider == "ollama");

        let overall = if !db_ok {
            "unhealthy"
        } else if snapshot.runtime_status == "healthy"
            && (ollama_cfg
                .map(|c| c.last_health_status == "healthy")
                .unwrap_or(false)
                || self.models.gemini_configured())
        {
            "healthy"
        } else {
            "degraded"
        };

        serde_json::json!({
            "status": overall,
            "timestamp": Utc::now().to_rfc3339(),
            "database": { "status": if db_ok { "healthy" } else { "offline" }, "engine": "sqlite_wal" },
            "agent_runtime": {
                "status": snapshot.runtime_status,
                "url": self.config.agent_runtime_url,
                "detail": snapshot.runtime_detail,
            },
            "providers": {
                "gemini": {
                    "status": gemini_cfg.map(|c| c.last_health_status.as_str()).unwrap_or("unknown"),
                    "configured": self.models.gemini_configured(),
                    "enabled": gemini_cfg.map(|c| c.enabled).unwrap_or(true),
                    "default_builder_model": gemini_cfg.map(|c| c.default_builder_model.as_str()),
                    "default_reviewer_model": gemini_cfg.map(|c| c.default_reviewer_model.as_str()),
                },
                "ollama": {
                    "status": ollama_cfg.map(|c| c.last_health_status.as_str()).unwrap_or("unknown"),
                    "enabled": ollama_cfg.map(|c| c.enabled).unwrap_or(true),
                    "base_url": ollama_cfg.and_then(|c| c.base_url.as_deref()),
                    "default_builder_model": ollama_cfg.map(|c| c.default_builder_model.as_str()),
                    "default_reviewer_model": ollama_cfg.map(|c| c.default_reviewer_model.as_str()),
                    "available_models": snapshot.ollama_available_models,
                    "loaded_models": snapshot.ollama_loaded_models,
                }
            },
            "host_resources": self.sample_host_resources(),
        })
    }
}
