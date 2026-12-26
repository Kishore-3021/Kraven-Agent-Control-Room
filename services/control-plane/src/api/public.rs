use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::Json;
use chrono::Utc;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::Row;

use crate::api::error::ApiError;
use crate::api::AppState;
use crate::approvals::ApprovalDecisionInput;
use crate::events::{EventFilter, NewEvent};
use crate::memory::{MemoryCreateInput, MemoryQuery, MemoryUpdateInput};
use crate::models::{ProviderConfigUpdate, RoutingPolicy};
use crate::tasks::TaskCreateInput;

pub async fn get_health(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    Ok(Json(state.monitoring.get_health_snapshot().await))
}

pub async fn get_overview(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    let counts_rows = sqlx::query("SELECT status, COUNT(*) as cnt FROM tasks GROUP BY status")
        .fetch_all(&state.pool)
        .await?;

    let mut queued = 0_i64;
    let mut running = 0_i64;
    let mut awaiting_approval = 0_i64;
    let mut paused = 0_i64;
    let mut completed = 0_i64;
    let mut failed = 0_i64;
    let mut cancelled = 0_i64;

    for r in counts_rows {
        let s: String = r.get("status");
        let c: i64 = r.get("cnt");
        match s.as_str() {
            "queued" => queued += c,
            "preparing_workspace" | "building" | "reviewing" | "revision_requested" => running += c,
            "awaiting_approval" => awaiting_approval += c,
            "paused" => paused += c,
            "completed" => completed += c,
            "failed" => failed += c,
            "cancelled" => cancelled += c,
            _ => {}
        }
    }

    let pending_approvals: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM approvals WHERE status = 'pending'")
            .fetch_one(&state.pool)
            .await?;

    let agents = state.agents.list_agents().await?;
    let recent_events = state
        .events
        .query_events(&EventFilter {
            limit: Some(25),
            ..Default::default()
        })
        .await?;
    let latest_seq = state.events.latest_seq().await?;
    let health = state.monitoring.get_health_snapshot().await;
    let policy = state.models.get_routing_policy().await?;

    Ok(Json(json!({
        "latest_event_seq": latest_seq,
        "system_health": health,
        "task_counts": {
            "queued": queued,
            "running": running,
            "awaiting_approval": awaiting_approval,
            "paused": paused,
            "completed": completed,
            "failed": failed,
            "cancelled": cancelled,
        },
        "pending_approvals_count": pending_approvals,
        "agents": agents,
        "routing_summary": {
            "default_mode": policy.default_mode,
            "prefer_cross_provider_review": policy.prefer_cross_provider_review,
            "ollama_max_concurrent_requests": policy.ollama_max_concurrent_requests,
        },
        "recent_events": recent_events,
    })))
}

pub async fn emergency_stop(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    let attempts = state
        .tasks
        .emergency_stop_all()
        .await
        .map_err(ApiError::internal)?;
    for aid in &attempts {
        state.orchestrator.notify_runtime_cancel(aid).await;
    }
    Ok(Json(json!({
        "status": "stopped",
        "cancelled_attempts": attempts,
    })))
}

pub async fn list_agents(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    let agents = state.agents.list_agents().await?;
    Ok(Json(json!({ "agents": agents })))
}

pub async fn get_agent(
    Path(agent_id): Path<String>,
    State(state): State<AppState>,
) -> Result<Json<Value>, ApiError> {
    let Some(detail) = state.agents.get_agent_detail(&agent_id).await? else {
        return Err(ApiError::not_found(format!("Agent '{agent_id}' not found")));
    };
    Ok(Json(
        serde_json::to_value(detail).unwrap_or_else(|_| json!({})),
    ))
}

#[derive(Debug, Default, Deserialize)]
pub struct TaskListQuery {
    pub status: Option<String>,
    pub privacy_level: Option<String>,
    pub limit: Option<i64>,
}

pub async fn list_tasks(
    Query(q): Query<TaskListQuery>,
    State(state): State<AppState>,
) -> Result<Json<Value>, ApiError> {
    let tasks = state
        .tasks
        .list_tasks(
            q.status.as_deref(),
            q.privacy_level.as_deref(),
            q.limit.unwrap_or(50),
        )
        .await?;
    Ok(Json(json!({ "tasks": tasks })))
}

pub async fn create_task(
    headers: HeaderMap,
    State(state): State<AppState>,
    Json(mut input): Json<TaskCreateInput>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    if input.target_workspace_path.trim().is_empty() {
        input.target_workspace_path = state.config.repo_root.to_string_lossy().to_string();
    }
    let idem = headers
        .get("Idempotency-Key")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let (task, newly_created) = state.tasks.create_task(input, idem).await.map_err(|msg| {
        if msg.starts_with("PRIVACY_POLICY_CLOUD_BLOCKED") {
            ApiError::bad_request("PRIVACY_POLICY_CLOUD_BLOCKED", msg)
        } else {
            ApiError::bad_request("VALIDATION_ERROR", msg)
        }
    })?;

    if newly_created {
        state.orchestrator.notify_work();
    }
    let code = if newly_created {
        StatusCode::CREATED
    } else {
        StatusCode::OK
    };
    Ok((code, Json(serde_json::to_value(task).unwrap())))
}

pub async fn get_task(
    Path(task_id): Path<String>,
    State(state): State<AppState>,
) -> Result<Json<Value>, ApiError> {
    let Some(detail) = state.tasks.get_task_detail(&task_id).await? else {
        return Err(ApiError::not_found(format!("Task '{task_id}' not found")));
    };
    Ok(Json(serde_json::to_value(detail).unwrap()))
}

pub async fn pause_task(
    Path(task_id): Path<String>,
    State(state): State<AppState>,
) -> Result<Json<Value>, ApiError> {
    let updated = state
        .tasks
        .pause_task(&task_id)
        .await
        .map_err(|m| ApiError::bad_request("INVALID_STATE", m))?;
    Ok(Json(serde_json::to_value(updated).unwrap()))
}

pub async fn resume_task(
    Path(task_id): Path<String>,
    State(state): State<AppState>,
) -> Result<Json<Value>, ApiError> {
    let updated = state
        .tasks
        .resume_task(&task_id)
        .await
        .map_err(|m| ApiError::bad_request("INVALID_STATE", m))?;
    state.orchestrator.notify_work();
    Ok(Json(serde_json::to_value(updated).unwrap()))
}

pub async fn cancel_task(
    Path(task_id): Path<String>,
    State(state): State<AppState>,
) -> Result<Json<Value>, ApiError> {
    let (updated, attempts) = state
        .tasks
        .cancel_task(&task_id, "Cancelled by operator via Control Room")
        .await
        .map_err(|m| ApiError::bad_request("CANCEL_FAILED", m))?;
    for aid in &attempts {
        state.orchestrator.notify_runtime_cancel(aid).await;
    }
    Ok(Json(serde_json::to_value(updated).unwrap()))
}

pub async fn rollback_task(
    Path(task_id): Path<String>,
    State(state): State<AppState>,
) -> Result<Json<Value>, ApiError> {
    let updated = state
        .tasks
        .rollback_task_workspace(&task_id)
        .await
        .map_err(|m| ApiError::bad_request("ROLLBACK_FAILED", m))?;
    Ok(Json(serde_json::to_value(updated).unwrap()))
}

pub async fn list_task_artifacts(
    Path(task_id): Path<String>,
    State(state): State<AppState>,
) -> Result<Json<Value>, ApiError> {
    let artifacts = state.tasks.list_task_artifacts(&task_id).await?;
    Ok(Json(json!({ "artifacts": artifacts })))
}

pub async fn get_artifact_content(
    Path(artifact_id): Path<String>,
    State(state): State<AppState>,
) -> Result<Json<Value>, ApiError> {
    let Some((artifact, content)) = state
        .tasks
        .read_artifact_content(&artifact_id)
        .await
        .map_err(ApiError::internal)?
    else {
        return Err(ApiError::not_found("Artifact not found"));
    };
    Ok(Json(json!({
        "artifact": artifact,
        "content": content,
    })))
}

pub async fn list_events(
    Query(filter): Query<EventFilter>,
    State(state): State<AppState>,
) -> Result<Json<Value>, ApiError> {
    let latest_seq = state.events.latest_seq().await?;
    let events = state.events.query_events(&filter).await?;
    Ok(Json(json!({
        "latest_event_seq": latest_seq,
        "events": events,
    })))
}

pub async fn get_models_status(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    let health = state.monitoring.get_health_snapshot().await;
    let configs = state.models.list_provider_configs().await?;
    let analytics = state.models.get_usage_analytics().await?;
    Ok(Json(json!({
        "providers_health": health.get("providers").cloned().unwrap_or_else(|| json!({})),
        "provider_configs": configs,
        "usage_by_model": analytics.get("by_model").cloned().unwrap_or_else(|| json!([])),
    })))
}

pub async fn trigger_provider_health_check(
    Path(_provider): Path<String>,
    State(state): State<AppState>,
) -> Result<Json<Value>, ApiError> {
    let _ = state.monitoring.probe_dependencies().await;
    get_models_status(State(state)).await
}

pub async fn update_provider_config(
    Path(provider): Path<String>,
    State(state): State<AppState>,
    Json(update): Json<ProviderConfigUpdate>,
) -> Result<Json<Value>, ApiError> {
    let Some(updated) = state
        .models
        .update_provider_config(&provider, update)
        .await?
    else {
        return Err(ApiError::not_found(format!(
            "Provider '{provider}' not found"
        )));
    };
    Ok(Json(serde_json::to_value(updated).unwrap()))
}

pub async fn get_routing_policy(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    let policy = state.models.get_routing_policy().await?;
    Ok(Json(serde_json::to_value(policy).unwrap()))
}

pub async fn update_routing_policy(
    State(state): State<AppState>,
    Json(policy): Json<RoutingPolicy>,
) -> Result<Json<Value>, ApiError> {
    let updated = state
        .models
        .update_routing_policy(policy)
        .await
        .map_err(|m| ApiError::bad_request("INVALID_ROUTING_POLICY", m))?;
    Ok(Json(serde_json::to_value(updated).unwrap()))
}

#[derive(Debug, Default, Deserialize)]
pub struct ApprovalListQuery {
    pub status: Option<String>,
}

pub async fn list_approvals(
    Query(q): Query<ApprovalListQuery>,
    State(state): State<AppState>,
) -> Result<Json<Value>, ApiError> {
    let approvals = state.approvals.list_approvals(q.status.as_deref()).await?;
    Ok(Json(json!({ "approvals": approvals })))
}

pub async fn get_approval(
    Path(approval_id): Path<String>,
    State(state): State<AppState>,
) -> Result<Json<Value>, ApiError> {
    let Some(app) = state.approvals.get_approval(&approval_id).await? else {
        return Err(ApiError::not_found("Approval not found"));
    };
    Ok(Json(serde_json::to_value(app).unwrap()))
}

pub async fn decide_approval(
    Path(approval_id): Path<String>,
    State(state): State<AppState>,
    Json(input): Json<ApprovalDecisionInput>,
) -> Result<Json<Value>, ApiError> {
    let decided = state
        .approvals
        .decide_approval(&approval_id, input)
        .await
        .map_err(|m| ApiError::bad_request("APPROVAL_DECISION_ERROR", m))?;

    state
        .orchestrator
        .forward_approval_decision(&decided)
        .await
        .map_err(ApiError::internal)?;

    Ok(Json(serde_json::to_value(decided).unwrap()))
}

pub async fn list_memory(
    Query(q): Query<MemoryQuery>,
    State(state): State<AppState>,
) -> Result<Json<Value>, ApiError> {
    let entries = state.memory.list_entries(&q).await?;
    Ok(Json(json!({ "entries": entries })))
}

pub async fn create_memory(
    State(state): State<AppState>,
    Json(input): Json<MemoryCreateInput>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let entry = state
        .memory
        .create_entry(input)
        .await
        .map_err(|m| ApiError::bad_request("INVALID_MEMORY", m))?;
    let _ = state
        .events
        .emit(NewEvent {
            event_id: None,
            timestamp: None,
            event_type: "memory.created".to_string(),
            category: "memory".to_string(),
            source: "control_plane.operator".to_string(),
            correlation_id: "cor_operator_memory".to_string(),
            task_id: entry.source_task_id.clone(),
            attempt_id: None,
            agent_id: entry.owner_agent_id.clone(),
            severity: "info".to_string(),
            summary: format!("Memory created ({}): {}", entry.scope, entry.title),
            payload: json!({ "memory_id": entry.id, "scope": entry.scope }),
        })
        .await;
    Ok((
        StatusCode::CREATED,
        Json(serde_json::to_value(entry).unwrap()),
    ))
}

pub async fn update_memory(
    Path(memory_id): Path<String>,
    State(state): State<AppState>,
    Json(input): Json<MemoryUpdateInput>,
) -> Result<Json<Value>, ApiError> {
    let Some(updated) = state
        .memory
        .update_entry(&memory_id, input)
        .await
        .map_err(|m| ApiError::bad_request("MEMORY_UPDATE_ERROR", m))?
    else {
        return Err(ApiError::not_found("Memory entry not found"));
    };
    let _ = state
        .events
        .emit(NewEvent {
            event_id: None,
            timestamp: None,
            event_type: "memory.updated".to_string(),
            category: "memory".to_string(),
            source: "control_plane.operator".to_string(),
            correlation_id: "cor_operator_memory".to_string(),
            task_id: updated.source_task_id.clone(),
            attempt_id: None,
            agent_id: updated.owner_agent_id.clone(),
            severity: "info".to_string(),
            summary: format!(
                "Memory updated ({}, approved={}): {}",
                updated.scope, updated.approved, updated.title
            ),
            payload: json!({ "memory_id": updated.id, "approved": updated.approved }),
        })
        .await;
    Ok(Json(serde_json::to_value(updated).unwrap()))
}

pub async fn delete_memory(
    Path(memory_id): Path<String>,
    State(state): State<AppState>,
) -> Result<StatusCode, ApiError> {
    let deleted = state.memory.delete_entry(&memory_id).await?;
    if !deleted {
        return Err(ApiError::not_found("Memory entry not found"));
    }
    let _ = state
        .events
        .emit(NewEvent {
            event_id: None,
            timestamp: None,
            event_type: "memory.deleted".to_string(),
            category: "memory".to_string(),
            source: "control_plane.operator".to_string(),
            correlation_id: "cor_operator_memory".to_string(),
            task_id: None,
            attempt_id: None,
            agent_id: None,
            severity: "warn".to_string(),
            summary: format!("Memory entry deleted: {memory_id}"),
            payload: json!({ "memory_id": memory_id }),
        })
        .await;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn get_analytics_usage(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    let usage = state.models.get_usage_analytics().await?;
    Ok(Json(usage))
}

pub async fn get_settings(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    let rows = sqlx::query("SELECT key, value_json, description, updated_at FROM system_settings")
        .fetch_all(&state.pool)
        .await?;

    let mut map = serde_json::Map::new();
    for r in rows {
        let key: String = r.get("key");
        let val_str: String = r.get("value_json");
        let val: Value = serde_json::from_str(&val_str).unwrap_or(Value::Null);
        map.insert(
            key,
            json!({
                "value": val,
                "description": r.get::<String, _>("description"),
                "updated_at": r.get::<String, _>("updated_at"),
            }),
        );
    }
    Ok(Json(json!({
        "settings": map,
        "workspace_defaults": {
            "repo_root": state.config.repo_root.to_string_lossy(),
            "workspaces_dir": state.config.workspaces_dir.to_string_lossy(),
            "artifacts_dir": state.config.artifacts_dir.to_string_lossy(),
        }
    })))
}

pub async fn patch_settings(
    State(state): State<AppState>,
    Json(updates): Json<serde_json::Map<String, Value>>,
) -> Result<Json<Value>, ApiError> {
    let now = Utc::now().to_rfc3339();
    for (key, value) in updates {
        if key != "execution_limits" && key != "memory_policy" {
            return Err(ApiError::bad_request(
                "INVALID_SETTING_KEY",
                format!("Key '{key}' cannot be modified via general settings endpoint"),
            ));
        }
        let val_str =
            serde_json::to_string(&value).map_err(|e| ApiError::internal(e.to_string()))?;
        sqlx::query("UPDATE system_settings SET value_json = ?2, updated_at = ?3 WHERE key = ?1")
            .bind(&key)
            .bind(&val_str)
            .bind(&now)
            .execute(&state.pool)
            .await?;
    }
    get_settings(State(state)).await
}
