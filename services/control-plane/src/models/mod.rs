use std::collections::HashMap;

use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{Row, SqlitePool};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelTarget {
    pub provider: String,
    pub model: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RoleRoutingProfile {
    pub lightweight: ModelTarget,
    pub standard: ModelTarget,
    pub complex: ModelTarget,
    pub local_restricted: ModelTarget,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RoutingPolicy {
    pub default_mode: String,
    pub enforce_restricted_local_gate: bool,
    pub allow_cloud_to_local_fallback: bool,
    pub allow_local_to_cloud_fallback_for_non_private: bool,
    pub prefer_cross_provider_review: bool,
    pub daily_cloud_budget_usd: Option<f64>,
    pub ollama_max_concurrent_requests: usize,
    pub role_rules: HashMap<String, RoleRoutingProfile>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelPriceRate {
    pub input_per_1m_usd: f64,
    pub output_per_1m_usd: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProviderConfigRecord {
    pub provider: String,
    pub enabled: bool,
    pub base_url: Option<String>,
    pub default_builder_model: String,
    pub default_reviewer_model: String,
    pub timeout_seconds: i64,
    pub max_retries: i64,
    pub max_concurrency: i64,
    pub pricing: HashMap<String, ModelPriceRate>,
    pub last_health_status: String,
    pub last_health_detail: Value,
    pub last_health_checked_at: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProviderConfigUpdate {
    pub enabled: Option<bool>,
    pub base_url: Option<String>,
    pub default_builder_model: Option<String>,
    pub default_reviewer_model: Option<String>,
    pub timeout_seconds: Option<i64>,
    pub max_retries: Option<i64>,
    pub max_concurrency: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RoutingInput {
    pub role: String,
    pub privacy_level: String,
    pub complexity_hint: String,
    pub preferred_provider: String,
    pub preferred_model: Option<String>,
    pub builder_provider_used: Option<String>,
    pub gemini_available: bool,
    pub ollama_available: bool,
    pub remaining_budget_usd: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResolvedRoute {
    pub provider: String,
    pub model_name: String,
    pub fallback_provider: Option<String>,
    pub fallback_model_name: Option<String>,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RoutingBlockError {
    pub code: String,
    pub message: String,
}

#[derive(Clone)]
pub struct ModelService {
    pool: SqlitePool,
    gemini_key_present_in_env: bool,
}

impl ModelService {
    pub fn new(pool: SqlitePool, gemini_key_present_in_env: bool) -> Self {
        Self {
            pool,
            gemini_key_present_in_env,
        }
    }

    pub fn gemini_configured(&self) -> bool {
        self.gemini_key_present_in_env
    }

    pub async fn get_routing_policy(&self) -> Result<RoutingPolicy, sqlx::Error> {
        let raw: String = sqlx::query_scalar(
            "SELECT value_json FROM system_settings WHERE key = 'routing_policy'",
        )
        .fetch_one(&self.pool)
        .await?;
        let mut policy: RoutingPolicy =
            serde_json::from_str(&raw).expect("valid routing_policy JSON in system_settings");
        // Immutable safety invariant
        policy.enforce_restricted_local_gate = true;
        Ok(policy)
    }

    pub async fn update_routing_policy(
        &self,
        mut policy: RoutingPolicy,
    ) -> Result<RoutingPolicy, String> {
        policy.enforce_restricted_local_gate = true;
        for (role, profile) in &policy.role_rules {
            if profile.local_restricted.provider != "ollama" {
                return Err(format!(
                    "Role '{role}' local_restricted target must use provider 'ollama'"
                ));
            }
        }
        let json_str = serde_json::to_string(&policy).map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        sqlx::query(
            "UPDATE system_settings SET value_json = ?1, updated_at = ?2 WHERE key = 'routing_policy'",
        )
        .bind(&json_str)
        .bind(&now)
        .execute(&self.pool)
        .await
        .map_err(|e| e.to_string())?;

        Ok(policy)
    }

    pub async fn list_provider_configs(&self) -> Result<Vec<ProviderConfigRecord>, sqlx::Error> {
        let rows = sqlx::query(
            "SELECT provider, enabled, base_url, default_builder_model, default_reviewer_model,
                    timeout_seconds, max_retries, max_concurrency, pricing_json,
                    last_health_status, last_health_detail_json, last_health_checked_at, updated_at
             FROM provider_configs ORDER BY provider ASC",
        )
        .fetch_all(&self.pool)
        .await?;

        Ok(rows.iter().map(Self::map_provider_row).collect())
    }

    pub async fn update_provider_config(
        &self,
        provider: &str,
        update: ProviderConfigUpdate,
    ) -> Result<Option<ProviderConfigRecord>, sqlx::Error> {
        let all = self.list_provider_configs().await?;
        let Some(existing) = all.into_iter().find(|p| p.provider == provider) else {
            return Ok(None);
        };
        let now = Utc::now().to_rfc3339();
        sqlx::query(
            "UPDATE provider_configs
             SET enabled = ?2,
                 base_url = ?3,
                 default_builder_model = ?4,
                 default_reviewer_model = ?5,
                 timeout_seconds = ?6,
                 max_retries = ?7,
                 max_concurrency = ?8,
                 updated_at = ?9
             WHERE provider = ?1",
        )
        .bind(provider)
        .bind(if update.enabled.unwrap_or(existing.enabled) {
            1_i64
        } else {
            0_i64
        })
        .bind(update.base_url.or(existing.base_url))
        .bind(
            update
                .default_builder_model
                .unwrap_or(existing.default_builder_model),
        )
        .bind(
            update
                .default_reviewer_model
                .unwrap_or(existing.default_reviewer_model),
        )
        .bind(update.timeout_seconds.unwrap_or(existing.timeout_seconds))
        .bind(update.max_retries.unwrap_or(existing.max_retries))
        .bind(update.max_concurrency.unwrap_or(existing.max_concurrency))
        .bind(&now)
        .execute(&self.pool)
        .await?;

        let refreshed = self.list_provider_configs().await?;
        Ok(refreshed.into_iter().find(|p| p.provider == provider))
    }

    pub async fn update_provider_health(
        &self,
        provider: &str,
        status: &str,
        detail: &Value,
    ) -> Result<(), sqlx::Error> {
        let now = Utc::now().to_rfc3339();
        let detail_str = serde_json::to_string(detail).unwrap_or_else(|_| "{}".into());
        sqlx::query(
            "UPDATE provider_configs
             SET last_health_status = ?2,
                 last_health_detail_json = ?3,
                 last_health_checked_at = ?4
             WHERE provider = ?1",
        )
        .bind(provider)
        .bind(status)
        .bind(&detail_str)
        .bind(&now)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub fn resolve_route_pure(
        policy: &RoutingPolicy,
        providers: &[ProviderConfigRecord],
        input: &RoutingInput,
    ) -> Result<ResolvedRoute, RoutingBlockError> {
        let ollama_cfg = providers.iter().find(|p| p.provider == "ollama");
        let gemini_cfg = providers.iter().find(|p| p.provider == "gemini");
        let is_review_role = matches!(
            input.role.as_str(),
            "REVIEWER"
                | "SECURITY_AUDITOR"
                | "SUPPLY_CHAIN_AUDITOR"
                | "ACCESSIBILITY_AUDITOR"
                | "SRE_ANALYST"
                | "ARCHITECT"
                | "QA_ENGINEER"
        );
        let effective_policy_role = if policy.role_rules.contains_key(&input.role) {
            input.role.as_str()
        } else if is_review_role {
            "REVIEWER"
        } else {
            "BUILDER"
        };
        let local_default_model = if is_review_role {
            ollama_cfg
                .map(|c| c.default_reviewer_model.clone())
                .unwrap_or_else(|| "qwen3.5:4b".to_string())
        } else {
            ollama_cfg
                .map(|c| c.default_builder_model.clone())
                .unwrap_or_else(|| "qwen2.5-coder:7b".to_string())
        };
        let cloud_default_model = if is_review_role {
            gemini_cfg
                .map(|c| c.default_reviewer_model.clone())
                .unwrap_or_else(|| "gemini-2.5-pro".to_string())
        } else {
            gemini_cfg
                .map(|c| c.default_builder_model.clone())
                .unwrap_or_else(|| "gemini-2.5-flash".to_string())
        };

        // HARD PRIVACY INVARIANT: restricted_local NEVER routes or falls back to cloud
        if input.privacy_level == "restricted_local" {
            if input.preferred_provider == "gemini" {
                return Err(RoutingBlockError {
                    code: "PRIVACY_POLICY_CLOUD_BLOCKED".to_string(),
                    message: "Task privacy_level 'restricted_local' prohibits routing to cloud provider 'gemini'.".to_string(),
                });
            }
            if !input.ollama_available {
                return Err(RoutingBlockError {
                    code: "LOCAL_PROVIDER_UNAVAILABLE_FOR_RESTRICTED_TASK".to_string(),
                    message: "Local Ollama provider is offline or disabled, and restricted_local policy forbids cloud fallback.".to_string(),
                });
            }
            let model = input
                .preferred_model
                .clone()
                .or_else(|| {
                    policy
                        .role_rules
                        .get(&input.role)
                        .map(|r| r.local_restricted.model.clone())
                })
                .unwrap_or(local_default_model);

            return Ok(ResolvedRoute {
                provider: "ollama".to_string(),
                model_name: model,
                fallback_provider: None,
                fallback_model_name: None,
                reason: "Pinned to local Ollama by restricted_local privacy gate (cloud fallback disabled)".to_string(),
            });
        }

        // Explicit operator override for non-restricted task
        if input.preferred_provider == "gemini" {
            if !input.gemini_available {
                if policy.allow_cloud_to_local_fallback && input.ollama_available {
                    return Ok(ResolvedRoute {
                        provider: "ollama".to_string(),
                        model_name: local_default_model,
                        fallback_provider: None,
                        fallback_model_name: None,
                        reason:
                            "Preferred Gemini unavailable/unconfigured; fell back to local Ollama"
                                .to_string(),
                    });
                }
                return Err(RoutingBlockError {
                    code: "PROVIDER_UNAVAILABLE".to_string(),
                    message: "Preferred provider 'gemini' is unconfigured or offline and fallback is unavailable.".to_string(),
                });
            }
            return Ok(ResolvedRoute {
                provider: "gemini".to_string(),
                model_name: input.preferred_model.clone().unwrap_or(cloud_default_model),
                fallback_provider: if policy.allow_cloud_to_local_fallback && input.ollama_available
                {
                    Some("ollama".to_string())
                } else {
                    None
                },
                fallback_model_name: if policy.allow_cloud_to_local_fallback
                    && input.ollama_available
                {
                    Some(local_default_model)
                } else {
                    None
                },
                reason: "Selected Gemini via explicit task override".to_string(),
            });
        }

        if input.preferred_provider == "ollama" {
            if !input.ollama_available {
                if policy.allow_local_to_cloud_fallback_for_non_private && input.gemini_available {
                    return Ok(ResolvedRoute {
                        provider: "gemini".to_string(),
                        model_name: cloud_default_model,
                        fallback_provider: None,
                        fallback_model_name: None,
                        reason:
                            "Preferred Ollama offline; fell back to Gemini for non-private task"
                                .to_string(),
                    });
                }
                return Err(RoutingBlockError {
                    code: "PROVIDER_UNAVAILABLE".to_string(),
                    message:
                        "Preferred provider 'ollama' is offline and cloud fallback is disabled."
                            .to_string(),
                });
            }
            return Ok(ResolvedRoute {
                provider: "ollama".to_string(),
                model_name: input.preferred_model.clone().unwrap_or(local_default_model),
                fallback_provider: if policy.allow_local_to_cloud_fallback_for_non_private
                    && input.gemini_available
                {
                    Some("gemini".to_string())
                } else {
                    None
                },
                fallback_model_name: if policy.allow_local_to_cloud_fallback_for_non_private
                    && input.gemini_available
                {
                    Some(cloud_default_model)
                } else {
                    None
                },
                reason: "Selected local Ollama via explicit task override".to_string(),
            });
        }

        // Policy-driven automatic routing
        if policy.default_mode == "local_only" {
            if !input.ollama_available {
                return Err(RoutingBlockError {
                    code: "PROVIDER_UNAVAILABLE".to_string(),
                    message: "Routing mode is local_only, but Ollama is unavailable.".to_string(),
                });
            }
            return Ok(ResolvedRoute {
                provider: "ollama".to_string(),
                model_name: local_default_model,
                fallback_provider: None,
                fallback_model_name: None,
                reason: "Global routing mode set to local_only".to_string(),
            });
        }

        let budget_exhausted = input
            .remaining_budget_usd
            .map(|b| b <= 0.0)
            .unwrap_or(false);

        let target = policy
            .role_rules
            .get(effective_policy_role)
            .map(|profile| match input.complexity_hint.as_str() {
                "lightweight" => profile.lightweight.clone(),
                "complex" => profile.complex.clone(),
                _ => profile.standard.clone(),
            })
            .unwrap_or(ModelTarget {
                provider: "ollama".to_string(),
                model: local_default_model.clone(),
            });

        // Cross-provider independence check for REVIEWER / specialist auditors when enabled
        let mut chosen_provider = target.provider;
        let mut chosen_model = target.model;
        let mut reason = format!(
            "Policy rule for role={} complexity={}",
            input.role, input.complexity_hint
        );

        if is_review_role
            && policy.prefer_cross_provider_review
            && input.builder_provider_used.as_deref() == Some("ollama")
            && input.gemini_available
            && !budget_exhausted
        {
            chosen_provider = "gemini".to_string();
            chosen_model = cloud_default_model.clone();
            reason = "Cross-provider independent review (Builder used Ollama -> Reviewer routed to Gemini)".to_string();
        }

        if chosen_provider == "gemini" && (!input.gemini_available || budget_exhausted) {
            if input.ollama_available && policy.allow_cloud_to_local_fallback {
                return Ok(ResolvedRoute {
                    provider: "ollama".to_string(),
                    model_name: local_default_model,
                    fallback_provider: None,
                    fallback_model_name: None,
                    reason: if budget_exhausted {
                        "Cloud budget exhausted; routed to local Ollama".to_string()
                    } else {
                        "Gemini unconfigured or unavailable; routed to local Ollama".to_string()
                    },
                });
            }
            return Err(RoutingBlockError {
                code: "PROVIDER_UNAVAILABLE".to_string(),
                message:
                    "Gemini unavailable or budget exhausted and local Ollama is not available."
                        .to_string(),
            });
        }

        if chosen_provider == "ollama" && !input.ollama_available {
            if input.gemini_available
                && policy.allow_local_to_cloud_fallback_for_non_private
                && !budget_exhausted
            {
                return Ok(ResolvedRoute {
                    provider: "gemini".to_string(),
                    model_name: cloud_default_model,
                    fallback_provider: None,
                    fallback_model_name: None,
                    reason:
                        "Ollama unavailable; fell back to Gemini per non-private fallback policy"
                            .to_string(),
                });
            }
            return Err(RoutingBlockError {
                code: "PROVIDER_UNAVAILABLE".to_string(),
                message: "Ollama is unavailable and local-to-cloud fallback is disabled."
                    .to_string(),
            });
        }

        let (fallback_provider, fallback_model_name) = if chosen_provider == "gemini"
            && policy.allow_cloud_to_local_fallback
            && input.ollama_available
        {
            (Some("ollama".to_string()), Some(local_default_model))
        } else if chosen_provider == "ollama"
            && policy.allow_local_to_cloud_fallback_for_non_private
            && input.gemini_available
            && !budget_exhausted
        {
            (Some("gemini".to_string()), Some(cloud_default_model))
        } else {
            (None, None)
        };

        Ok(ResolvedRoute {
            provider: chosen_provider,
            model_name: chosen_model,
            fallback_provider,
            fallback_model_name,
            reason,
        })
    }

    pub fn estimate_cost_usd(
        providers: &[ProviderConfigRecord],
        provider: &str,
        model_name: &str,
        prompt_tokens: Option<i64>,
        completion_tokens: Option<i64>,
    ) -> (Option<f64>, bool) {
        if provider == "ollama" {
            return (Some(0.0), false);
        }
        let (Some(pt), Some(ct)) = (prompt_tokens, completion_tokens) else {
            return (None, true);
        };
        let Some(cfg) = providers.iter().find(|p| p.provider == provider) else {
            return (None, true);
        };
        let Some(rate) = cfg.pricing.get(model_name) else {
            return (None, true);
        };
        let cost = (pt as f64 / 1_000_000.0) * rate.input_per_1m_usd
            + (ct as f64 / 1_000_000.0) * rate.output_per_1m_usd;
        (Some((cost * 1_000_000.0).round() / 1_000_000.0), true)
    }

    pub async fn get_usage_analytics(&self) -> Result<Value, sqlx::Error> {
        let provider_rows = sqlx::query(
            "SELECT provider,
                    model_name,
                    COUNT(*) as total_requests,
                    SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END) as succeeded_requests,
                    SUM(CASE WHEN status != 'succeeded' THEN 1 ELSE 0 END) as failed_requests,
                    AVG(CAST(latency_ms AS REAL)) as avg_latency_ms,
                    MAX(latency_ms) as max_latency_ms,
                    COALESCE(SUM(prompt_tokens), 0) as prompt_tokens,
                    COALESCE(SUM(completion_tokens), 0) as completion_tokens,
                    COALESCE(SUM(total_tokens), 0) as total_tokens,
                    SUM(estimated_cost_usd) as total_estimated_cost_usd
             FROM model_requests
             GROUP BY provider, model_name
             ORDER BY total_requests DESC",
        )
        .fetch_all(&self.pool)
        .await?;

        let by_model: Vec<Value> = provider_rows
            .iter()
            .map(|r| {
                serde_json::json!({
                    "provider": r.get::<String, _>("provider"),
                    "model_name": r.get::<String, _>("model_name"),
                    "total_requests": r.get::<i64, _>("total_requests"),
                    "succeeded_requests": r.get::<i64, _>("succeeded_requests"),
                    "failed_requests": r.get::<i64, _>("failed_requests"),
                    "avg_latency_ms": r.get::<Option<f64>, _>("avg_latency_ms").unwrap_or(0.0).round(),
                    "max_latency_ms": r.get::<Option<i64>, _>("max_latency_ms").unwrap_or(0),
                    "prompt_tokens": r.get::<i64, _>("prompt_tokens"),
                    "completion_tokens": r.get::<i64, _>("completion_tokens"),
                    "total_tokens": r.get::<i64, _>("total_tokens"),
                    "estimated_cost_usd": r.get::<Option<f64>, _>("total_estimated_cost_usd"),
                    "is_estimate": r.get::<String, _>("provider") != "ollama",
                })
            })
            .collect();

        let task_outcomes = sqlx::query(
            "SELECT status, COUNT(*) as count, AVG(CAST(current_revision AS REAL)) as avg_revisions
             FROM tasks
             GROUP BY status",
        )
        .fetch_all(&self.pool)
        .await?;

        let outcomes: Vec<Value> = task_outcomes
            .iter()
            .map(|r| {
                serde_json::json!({
                    "status": r.get::<String, _>("status"),
                    "count": r.get::<i64, _>("count"),
                    "avg_revisions": r.get::<Option<f64>, _>("avg_revisions").unwrap_or(0.0),
                })
            })
            .collect();

        let recent_series_rows = sqlx::query(
            "SELECT id, provider, model_name, latency_ms, COALESCE(total_tokens, 0) as total_tokens,
                    estimated_cost_usd, status, created_at
             FROM model_requests
             ORDER BY created_at DESC
             LIMIT 50",
        )
        .fetch_all(&self.pool)
        .await?;

        let mut recent_requests: Vec<Value> = recent_series_rows
            .iter()
            .map(|r| {
                serde_json::json!({
                    "id": r.get::<String, _>("id"),
                    "provider": r.get::<String, _>("provider"),
                    "model_name": r.get::<String, _>("model_name"),
                    "latency_ms": r.get::<i64, _>("latency_ms"),
                    "total_tokens": r.get::<i64, _>("total_tokens"),
                    "estimated_cost_usd": r.get::<Option<f64>, _>("estimated_cost_usd"),
                    "status": r.get::<String, _>("status"),
                    "created_at": r.get::<String, _>("created_at"),
                })
            })
            .collect();
        recent_requests.reverse();

        Ok(serde_json::json!({
            "by_model": by_model,
            "task_outcomes": outcomes,
            "recent_requests": recent_requests,
        }))
    }

    fn map_provider_row(r: &sqlx::sqlite::SqliteRow) -> ProviderConfigRecord {
        let pricing_str: String = r.get("pricing_json");
        let pricing: HashMap<String, ModelPriceRate> =
            serde_json::from_str(&pricing_str).unwrap_or_default();
        let detail_str: Option<String> = r.get("last_health_detail_json");
        let last_health_detail = detail_str
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_else(|| serde_json::json!({}));

        ProviderConfigRecord {
            provider: r.get("provider"),
            enabled: r.get::<i64, _>("enabled") != 0,
            base_url: r.get("base_url"),
            default_builder_model: r.get("default_builder_model"),
            default_reviewer_model: r.get("default_reviewer_model"),
            timeout_seconds: r.get("timeout_seconds"),
            max_retries: r.get("max_retries"),
            max_concurrency: r.get("max_concurrency"),
            pricing,
            last_health_status: r.get("last_health_status"),
            last_health_detail,
            last_health_checked_at: r.get("last_health_checked_at"),
            updated_at: r.get("updated_at"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_policy() -> RoutingPolicy {
        let mut role_rules = HashMap::new();
        role_rules.insert(
            "BUILDER".to_string(),
            RoleRoutingProfile {
                lightweight: ModelTarget {
                    provider: "ollama".into(),
                    model: "qwen2.5-coder:7b".into(),
                },
                standard: ModelTarget {
                    provider: "ollama".into(),
                    model: "qwen2.5-coder:7b".into(),
                },
                complex: ModelTarget {
                    provider: "gemini".into(),
                    model: "gemini-2.5-pro".into(),
                },
                local_restricted: ModelTarget {
                    provider: "ollama".into(),
                    model: "qwen2.5-coder:7b".into(),
                },
            },
        );
        RoutingPolicy {
            default_mode: "hybrid_auto".into(),
            enforce_restricted_local_gate: true,
            allow_cloud_to_local_fallback: true,
            allow_local_to_cloud_fallback_for_non_private: true,
            prefer_cross_provider_review: true,
            daily_cloud_budget_usd: Some(5.0),
            ollama_max_concurrent_requests: 1,
            role_rules,
        }
    }

    #[test]
    fn restricted_local_never_falls_back_to_gemini_even_when_ollama_offline() {
        let policy = sample_policy();
        let err = ModelService::resolve_route_pure(
            &policy,
            &[],
            &RoutingInput {
                role: "BUILDER".into(),
                privacy_level: "restricted_local".into(),
                complexity_hint: "complex".into(),
                preferred_provider: "auto".into(),
                preferred_model: None,
                builder_provider_used: None,
                gemini_available: true,
                ollama_available: false,
                remaining_budget_usd: Some(5.0),
            },
        )
        .expect_err("must block cloud fallback for restricted_local");

        assert_eq!(err.code, "LOCAL_PROVIDER_UNAVAILABLE_FOR_RESTRICTED_TASK");
    }

    #[test]
    fn restricted_local_blocks_explicit_gemini_override() {
        let policy = sample_policy();
        let err = ModelService::resolve_route_pure(
            &policy,
            &[],
            &RoutingInput {
                role: "BUILDER".into(),
                privacy_level: "restricted_local".into(),
                complexity_hint: "standard".into(),
                preferred_provider: "gemini".into(),
                preferred_model: None,
                builder_provider_used: None,
                gemini_available: true,
                ollama_available: true,
                remaining_budget_usd: Some(5.0),
            },
        )
        .expect_err("must block explicit gemini on restricted_local");

        assert_eq!(err.code, "PRIVACY_POLICY_CLOUD_BLOCKED");
    }
}
