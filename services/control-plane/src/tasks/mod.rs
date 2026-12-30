use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{Row, SqlitePool};
use uuid::Uuid;

use crate::agents::{
    AgentAttemptHistoryItem, AgentMessageRecord, AgentService, CapabilityMatchRequest,
    ToolExecutionRecord,
};
use crate::approvals::ApprovalRecord;
use crate::config::AppConfig;
use crate::events::{EventHub, NewEvent};
use crate::security::{sha256_hex, validate_target_workspace_path};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaskCreateInput {
    pub title: String,
    pub description: String,
    pub acceptance_criteria: Vec<String>,
    pub target_workspace_path: String,
    #[serde(default = "default_privacy")]
    pub privacy_level: String,
    #[serde(default = "default_complexity")]
    pub complexity_hint: String,
    #[serde(default = "default_provider")]
    pub preferred_provider: String,
    pub preferred_model: Option<String>,
    pub builder_agent_id: Option<String>,
    pub reviewer_agent_id: Option<String>,
    #[serde(default = "default_task_mode")]
    pub task_mode: Option<String>,
    #[serde(default)]
    pub assignment_mode: Option<String>,
    #[serde(default)]
    pub required_capabilities: Option<Vec<String>>,
    pub max_revisions: Option<i64>,
    pub max_turns_per_attempt: Option<i64>,
    pub timeout_seconds: Option<i64>,
    pub budget_usd: Option<f64>,
}

fn default_privacy() -> String {
    "internal".to_string()
}
fn default_complexity() -> String {
    "standard".to_string()
}
fn default_provider() -> String {
    "auto".to_string()
}
fn default_task_mode() -> Option<String> {
    Some("workspace_mutation".to_string())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaskSummary {
    pub id: String,
    pub idempotency_key: Option<String>,
    pub title: String,
    pub description: String,
    pub acceptance_criteria: Vec<String>,
    pub status: String,
    pub task_mode: String,
    pub assignment_mode: String,
    pub required_capabilities: Vec<String>,
    pub matched_score_summary: Option<String>,
    pub assigned_agent_id: Option<String>,
    pub builder_agent_id: String,
    pub reviewer_agent_id: String,
    pub privacy_level: String,
    pub complexity_hint: String,
    pub preferred_provider: String,
    pub preferred_model: Option<String>,
    pub target_workspace_path: String,
    pub isolated_worktree_path: Option<String>,
    pub git_branch_name: Option<String>,
    pub base_commit_sha: Option<String>,
    pub is_git_worktree: bool,
    pub current_revision: i64,
    pub max_revisions: i64,
    pub max_turns_per_attempt: i64,
    pub timeout_seconds: i64,
    pub budget_usd: Option<f64>,
    pub spent_est_usd: f64,
    pub correlation_id: String,
    pub failure_code: Option<String>,
    pub failure_message: Option<String>,
    pub final_summary: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub started_at: Option<String>,
    pub completed_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ArtifactRecord {
    pub id: String,
    pub task_id: String,
    pub attempt_id: Option<String>,
    pub producer_agent_id: Option<String>,
    pub artifact_type: String,
    pub name: String,
    pub relative_path: Option<String>,
    pub mime_type: String,
    pub size_bytes: i64,
    pub sha256_hex: String,
    pub summary: Value,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaskDetail {
    pub task: TaskSummary,
    pub attempts: Vec<Value>,
    pub messages: Vec<AgentMessageRecord>,
    pub artifacts: Vec<ArtifactRecord>,
    pub approvals: Vec<ApprovalRecord>,
    pub tool_executions: Vec<ToolExecutionRecord>,
    pub model_requests: Vec<Value>,
}

#[derive(Clone)]
pub struct TaskService {
    pool: SqlitePool,
    config: AppConfig,
    events: EventHub,
}

impl TaskService {
    pub fn new(pool: SqlitePool, config: AppConfig, events: EventHub) -> Self {
        Self {
            pool,
            config,
            events,
        }
    }

    pub async fn create_task(
        &self,
        input: TaskCreateInput,
        idempotency_key: Option<String>,
    ) -> Result<(TaskSummary, bool), String> {
        let title = input.title.trim().to_string();
        if title.len() < 3 || title.len() > 200 {
            return Err("title must be between 3 and 200 characters".to_string());
        }
        let description = input.description.trim().to_string();
        if description.len() < 10 {
            return Err("description must be at least 10 characters".to_string());
        }
        let criteria: Vec<String> = input
            .acceptance_criteria
            .into_iter()
            .map(|c| c.trim().to_string())
            .filter(|c| !c.is_empty())
            .collect();
        if criteria.is_empty() {
            return Err("at least one non-empty acceptance criterion is required".to_string());
        }
        if !matches!(
            input.privacy_level.as_str(),
            "public" | "internal" | "restricted_local"
        ) {
            return Err("invalid privacy_level".to_string());
        }
        if !matches!(
            input.complexity_hint.as_str(),
            "lightweight" | "standard" | "complex"
        ) {
            return Err("invalid complexity_hint".to_string());
        }
        if !matches!(
            input.preferred_provider.as_str(),
            "auto" | "gemini" | "ollama"
        ) {
            return Err("invalid preferred_provider".to_string());
        }
        if input.privacy_level == "restricted_local" && input.preferred_provider == "gemini" {
            return Err(
                "PRIVACY_POLICY_CLOUD_BLOCKED: restricted_local tasks cannot select provider 'gemini'"
                    .to_string(),
            );
        }

        let canonical_ws = validate_target_workspace_path(&input.target_workspace_path)?;
        let ws_display = strip_verbatim_prefix(&canonical_ws);

        let task_mode = input
            .task_mode
            .as_deref()
            .map(|s| s.trim().to_lowercase())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "workspace_mutation".to_string());
        if !matches!(
            task_mode.as_str(),
            "workspace_mutation" | "readonly_audit" | "deliverable_artifact"
        ) {
            return Err(
                "task_mode must be 'workspace_mutation', 'readonly_audit', or 'deliverable_artifact'"
                    .to_string(),
            );
        }

        let requested_assignment_mode = input
            .assignment_mode
            .as_deref()
            .map(|s| s.trim().to_lowercase())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "manual".to_string());
        let is_auto_match = requested_assignment_mode == "capability_auto"
            || input.builder_agent_id.as_deref() == Some("auto")
            || input.reviewer_agent_id.as_deref() == Some("auto");
        let assignment_mode = if is_auto_match {
            "capability_auto".to_string()
        } else {
            "manual".to_string()
        };

        let mut required_capabilities: Vec<String> = input
            .required_capabilities
            .unwrap_or_default()
            .into_iter()
            .map(|c| c.trim().to_lowercase())
            .filter(|c| !c.is_empty())
            .collect();

        let agent_svc = AgentService::new(self.pool.clone());
        let (builder_agent_id, reviewer_agent_id, matched_score_summary) = if is_auto_match {
            let match_res = agent_svc
                .match_specialists(&CapabilityMatchRequest {
                    task_mode: task_mode.clone(),
                    required_capabilities: required_capabilities.clone(),
                    privacy_level: input.privacy_level.clone(),
                    text_hint: format!("{} {}", title, description),
                })
                .await?;
            if required_capabilities.is_empty() {
                required_capabilities = match_res.inferred_capabilities;
            }
            (
                match_res.primary_agent_id,
                match_res.verifier_agent_id,
                Some(match_res.summary),
            )
        } else {
            (
                input
                    .builder_agent_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("builder")
                    .to_string(),
                input
                    .reviewer_agent_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("reviewer")
                    .to_string(),
                None,
            )
        };

        let Some(primary_agent) = agent_svc
            .get_agent(&builder_agent_id)
            .await
            .map_err(|e| e.to_string())?
        else {
            return Err(format!(
                "Assigned builder_agent_id '{builder_agent_id}' is not registered"
            ));
        };
        if !primary_agent.enabled {
            return Err(format!(
                "Assigned specialist '{builder_agent_id}' is currently disabled"
            ));
        }

        match task_mode.as_str() {
            "workspace_mutation" => {
                if primary_agent.execution_mode != "worktree_mutation" {
                    return Err(format!(
                        "Assigned builder_agent_id '{}' has execution_mode '{}' (role '{}'); workspace_mutation tasks require a worktree_mutation producer specialist",
                        builder_agent_id, primary_agent.execution_mode, primary_agent.role
                    ));
                }
            }
            "deliverable_artifact" => {
                if primary_agent.execution_mode != "deliverable_artifact" {
                    return Err(format!(
                        "Assigned specialist '{}' has execution_mode '{}'; deliverable_artifact tasks require a deliverable specialist (research, data, advisory). Activate one in 02 Agents.",
                        builder_agent_id, primary_agent.execution_mode
                    ));
                }
            }
            "readonly_audit" => {}
            _ => {}
        }

        let Some(verifier_agent) = agent_svc
            .get_agent(&reviewer_agent_id)
            .await
            .map_err(|e| e.to_string())?
        else {
            return Err(format!(
                "Assigned reviewer_agent_id '{reviewer_agent_id}' is not registered"
            ));
        };
        if !verifier_agent.enabled {
            return Err(format!(
                "Assigned verifier '{reviewer_agent_id}' is currently disabled"
            ));
        }
        if verifier_agent.engine_class != "independent_auditor" {
            return Err(format!(
                "Assigned reviewer_agent_id '{}' uses engine '{}'; independent verification requires an independent_auditor specialist",
                reviewer_agent_id, verifier_agent.engine_class
            ));
        }
        if builder_agent_id == reviewer_agent_id {
            return Err(
                "Primary specialist and independent verifier cannot be the same agent".to_string(),
            );
        }

        // Idempotency check
        if let Some(ref idem) = idempotency_key {
            if let Some(existing) = self
                .get_task_by_idempotency_key(idem)
                .await
                .map_err(|e| e.to_string())?
            {
                return Ok((existing, false));
            }
        }

        let max_revisions = input
            .max_revisions
            .unwrap_or(self.config.default_max_revisions)
            .clamp(0, self.config.absolute_max_revisions);
        let max_turns = input
            .max_turns_per_attempt
            .unwrap_or(self.config.default_max_agent_turns)
            .clamp(1, 30);
        let timeout_seconds = input
            .timeout_seconds
            .unwrap_or(self.config.default_task_timeout_seconds)
            .clamp(10, 3600);

        let id = format!("tsk_{}", Uuid::new_v4());
        let correlation_id = format!("cor_{}", Uuid::new_v4());
        let now = Utc::now().to_rfc3339();
        let criteria_json = serde_json::to_string(&criteria).map_err(|e| e.to_string())?;
        let req_caps_json =
            serde_json::to_string(&required_capabilities).map_err(|e| e.to_string())?;

        let mut tx = self.pool.begin().await.map_err(|e| e.to_string())?;
        sqlx::query(
            "INSERT INTO tasks (
                id, idempotency_key, title, description, acceptance_criteria_json,
                status, task_mode, assignment_mode, required_capabilities_json, matched_score_summary,
                builder_agent_id, reviewer_agent_id, privacy_level, complexity_hint,
                preferred_provider, preferred_model, target_workspace_path, current_revision,
                max_revisions, max_turns_per_attempt, timeout_seconds, budget_usd,
                spent_est_usd, correlation_id, created_at, updated_at
             ) VALUES (
                ?1, ?2, ?3, ?4, ?5,
                'queued', ?6, ?7, ?8, ?9,
                ?10, ?11, ?12, ?13,
                ?14, ?15, ?16, 0,
                ?17, ?18, ?19, ?20,
                0.0, ?21, ?22, ?22
             )",
        )
        .bind(&id)
        .bind(&idempotency_key)
        .bind(&title)
        .bind(&description)
        .bind(&criteria_json)
        .bind(&task_mode)
        .bind(&assignment_mode)
        .bind(&req_caps_json)
        .bind(&matched_score_summary)
        .bind(&builder_agent_id)
        .bind(&reviewer_agent_id)
        .bind(&input.privacy_level)
        .bind(&input.complexity_hint)
        .bind(&input.preferred_provider)
        .bind(&input.preferred_model)
        .bind(&ws_display)
        .bind(max_revisions)
        .bind(max_turns)
        .bind(timeout_seconds)
        .bind(input.budget_usd)
        .bind(&correlation_id)
        .bind(&now)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

        let evt = EventHub::record_in_tx(
            &mut tx,
            NewEvent {
                event_id: None,
                timestamp: Some(now.clone()),
                event_type: "task.created".to_string(),
                category: "task".to_string(),
                source: "control_plane.tasks".to_string(),
                correlation_id: correlation_id.clone(),
                task_id: Some(id.clone()),
                attempt_id: None,
                agent_id: Some(builder_agent_id.clone()),
                severity: "info".to_string(),
                summary: format!(
                    "Task created: '{}' (mode={}, @{} -> @{}, privacy={})",
                    title, task_mode, builder_agent_id, reviewer_agent_id, input.privacy_level
                ),
                payload: serde_json::json!({
                    "title": title,
                    "task_mode": task_mode,
                    "assignment_mode": assignment_mode,
                    "matched_score_summary": matched_score_summary,
                    "builder_agent_id": builder_agent_id,
                    "reviewer_agent_id": reviewer_agent_id,
                    "privacy_level": input.privacy_level,
                    "complexity_hint": input.complexity_hint,
                    "preferred_provider": input.preferred_provider,
                    "criteria_count": criteria.len(),
                }),
            },
        )
        .await
        .map_err(|e| e.to_string())?;

        tx.commit().await.map_err(|e| e.to_string())?;
        self.events.broadcast_committed(evt);

        let created = self
            .get_task(&id)
            .await
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Task disappeared after creation".to_string())?;
        Ok((created, true))
    }

    pub async fn get_task_by_idempotency_key(
        &self,
        idem: &str,
    ) -> Result<Option<TaskSummary>, sqlx::Error> {
        let row = sqlx::query("SELECT * FROM tasks WHERE idempotency_key = ?1")
            .bind(idem)
            .fetch_optional(&self.pool)
            .await?;
        Ok(row.as_ref().map(Self::map_task_row))
    }

    pub async fn list_tasks(
        &self,
        status: Option<&str>,
        privacy_level: Option<&str>,
        limit: i64,
    ) -> Result<Vec<TaskSummary>, sqlx::Error> {
        let clamped = limit.clamp(1, 200);
        let rows = sqlx::query(
            "SELECT * FROM tasks
             WHERE (?1 IS NULL OR status = ?1)
               AND (?2 IS NULL OR privacy_level = ?2)
             ORDER BY created_at DESC
             LIMIT ?3",
        )
        .bind(status)
        .bind(privacy_level)
        .bind(clamped)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows.iter().map(Self::map_task_row).collect())
    }

    pub async fn get_task(&self, task_id: &str) -> Result<Option<TaskSummary>, sqlx::Error> {
        let row = sqlx::query("SELECT * FROM tasks WHERE id = ?1")
            .bind(task_id)
            .fetch_optional(&self.pool)
            .await?;
        Ok(row.as_ref().map(Self::map_task_row))
    }

    pub async fn get_task_detail(&self, task_id: &str) -> Result<Option<TaskDetail>, sqlx::Error> {
        let Some(task) = self.get_task(task_id).await? else {
            return Ok(None);
        };

        let attempt_rows =
            sqlx::query("SELECT * FROM task_attempts WHERE task_id = ?1 ORDER BY started_at ASC")
                .bind(task_id)
                .fetch_all(&self.pool)
                .await?;

        let attempts = attempt_rows
            .iter()
            .map(|r| {
                let report: Value = r
                    .get::<Option<String>, _>("report_json")
                    .and_then(|s| serde_json::from_str(&s).ok())
                    .unwrap_or(Value::Null);
                serde_json::json!({
                    "id": r.get::<String, _>("id"),
                    "task_id": r.get::<String, _>("task_id"),
                    "agent_id": r.get::<String, _>("agent_id"),
                    "phase": r.get::<String, _>("phase"),
                    "revision_number": r.get::<i64, _>("revision_number"),
                    "attempt_number": r.get::<i64, _>("attempt_number"),
                    "provider": r.get::<String, _>("provider"),
                    "model_name": r.get::<String, _>("model_name"),
                    "routing_reason": r.get::<String, _>("routing_reason"),
                    "status": r.get::<String, _>("status"),
                    "turn_count": r.get::<i64, _>("turn_count"),
                    "decision_summary": r.get::<Option<String>, _>("decision_summary"),
                    "report": report,
                    "error_code": r.get::<Option<String>, _>("error_code"),
                    "error_message": r.get::<Option<String>, _>("error_message"),
                    "started_at": r.get::<String, _>("started_at"),
                    "ended_at": r.get::<Option<String>, _>("ended_at"),
                })
            })
            .collect();

        let msg_rows =
            sqlx::query("SELECT * FROM agent_messages WHERE task_id = ?1 ORDER BY created_at ASC")
                .bind(task_id)
                .fetch_all(&self.pool)
                .await?;

        let messages = msg_rows
            .iter()
            .map(|r| AgentMessageRecord {
                id: r.get("id"),
                task_id: r.get("task_id"),
                attempt_id: r.get("attempt_id"),
                revision_number: r.get("revision_number"),
                from_agent_id: r.get("from_agent_id"),
                to_agent_id: r.get("to_agent_id"),
                message_type: r.get("message_type"),
                summary: r.get("summary"),
                structured_content: serde_json::from_str(
                    &r.get::<String, _>("structured_content_json"),
                )
                .unwrap_or_else(|_| serde_json::json!({})),
                created_at: r.get("created_at"),
            })
            .collect();

        let artifacts = self.list_task_artifacts(task_id).await?;

        let approval_rows =
            sqlx::query("SELECT * FROM approvals WHERE task_id = ?1 ORDER BY created_at DESC")
                .bind(task_id)
                .fetch_all(&self.pool)
                .await?;

        let approvals = approval_rows
            .iter()
            .map(|r| ApprovalRecord {
                id: r.get("id"),
                task_id: r.get("task_id"),
                attempt_id: r.get("attempt_id"),
                requesting_agent_id: r.get("requesting_agent_id"),
                action_type: r.get("action_type"),
                risk_level: r.get("risk_level"),
                reason: r.get("reason"),
                proposed_changes: serde_json::from_str(
                    &r.get::<String, _>("proposed_changes_json"),
                )
                .unwrap_or_else(|_| serde_json::json!({})),
                action_sha256: r.get("action_sha256"),
                status: r.get("status"),
                decision_note: r.get("decision_note"),
                decided_at: r.get("decided_at"),
                expires_at: r.get("expires_at"),
                created_at: r.get("created_at"),
            })
            .collect();

        let tool_rows =
            sqlx::query("SELECT * FROM tool_executions WHERE task_id = ?1 ORDER BY created_at ASC")
                .bind(task_id)
                .fetch_all(&self.pool)
                .await?;

        let tool_executions = tool_rows
            .iter()
            .map(|r| ToolExecutionRecord {
                id: r.get("id"),
                task_id: r.get("task_id"),
                attempt_id: r.get("attempt_id"),
                agent_id: r.get("agent_id"),
                turn_number: r.get("turn_number"),
                tool_name: r.get("tool_name"),
                arguments_redacted: serde_json::from_str(
                    &r.get::<String, _>("arguments_redacted_json"),
                )
                .unwrap_or_else(|_| serde_json::json!({})),
                status: r.get("status"),
                exit_code: r.get("exit_code"),
                duration_ms: r.get("duration_ms"),
                output_preview: r.get("output_preview"),
                approval_id: r.get("approval_id"),
                created_at: r.get("created_at"),
            })
            .collect();

        let model_rows =
            sqlx::query("SELECT * FROM model_requests WHERE task_id = ?1 ORDER BY created_at ASC")
                .bind(task_id)
                .fetch_all(&self.pool)
                .await?;

        let model_requests = model_rows
            .iter()
            .map(|r| {
                serde_json::json!({
                    "id": r.get::<String, _>("id"),
                    "attempt_id": r.get::<Option<String>, _>("attempt_id"),
                    "agent_id": r.get::<Option<String>, _>("agent_id"),
                    "turn_number": r.get::<i64, _>("turn_number"),
                    "provider": r.get::<String, _>("provider"),
                    "model_name": r.get::<String, _>("model_name"),
                    "status": r.get::<String, _>("status"),
                    "latency_ms": r.get::<i64, _>("latency_ms"),
                    "prompt_tokens": r.get::<Option<i64>, _>("prompt_tokens"),
                    "completion_tokens": r.get::<Option<i64>, _>("completion_tokens"),
                    "thinking_tokens": r.get::<Option<i64>, _>("thinking_tokens"),
                    "total_tokens": r.get::<Option<i64>, _>("total_tokens"),
                    "estimated_cost_usd": r.get::<Option<f64>, _>("estimated_cost_usd"),
                    "is_cost_estimate": r.get::<i64, _>("is_cost_estimate") != 0,
                    "created_at": r.get::<String, _>("created_at"),
                })
            })
            .collect();

        Ok(Some(TaskDetail {
            task,
            attempts,
            messages,
            artifacts,
            approvals,
            tool_executions,
            model_requests,
        }))
    }

    pub async fn pause_task(&self, task_id: &str) -> Result<TaskSummary, String> {
        let Some(task) = self.get_task(task_id).await.map_err(|e| e.to_string())? else {
            return Err("Task not found".to_string());
        };
        if matches!(
            task.status.as_str(),
            "completed" | "failed" | "cancelled" | "paused"
        ) {
            return Err(format!("Cannot pause task in status '{}'", task.status));
        }

        let now = Utc::now().to_rfc3339();
        let mut tx = self.pool.begin().await.map_err(|e| e.to_string())?;
        sqlx::query(
            "UPDATE tasks
             SET paused_previous_status = status, status = 'paused', updated_at = ?2
             WHERE id = ?1",
        )
        .bind(task_id)
        .bind(&now)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

        let evt = EventHub::record_in_tx(
            &mut tx,
            NewEvent {
                event_id: None,
                timestamp: Some(now),
                event_type: "task.paused".to_string(),
                category: "task".to_string(),
                source: "control_plane.operator".to_string(),
                correlation_id: task.correlation_id,
                task_id: Some(task_id.to_string()),
                attempt_id: None,
                agent_id: task.assigned_agent_id,
                severity: "info".to_string(),
                summary: format!("Task '{}' paused by operator", task.title),
                payload: serde_json::json!({ "previous_status": task.status }),
            },
        )
        .await
        .map_err(|e| e.to_string())?;
        tx.commit().await.map_err(|e| e.to_string())?;
        self.events.broadcast_committed(evt);

        self.get_task(task_id)
            .await
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Task not found".to_string())
    }

    pub async fn resume_task(&self, task_id: &str) -> Result<TaskSummary, String> {
        let Some(task) = self.get_task(task_id).await.map_err(|e| e.to_string())? else {
            return Err("Task not found".to_string());
        };
        if task.status != "paused" {
            return Err(format!("Task is not paused (status='{}')", task.status));
        }
        let prev: Option<String> =
            sqlx::query_scalar("SELECT paused_previous_status FROM tasks WHERE id = ?1")
                .bind(task_id)
                .fetch_one(&self.pool)
                .await
                .map_err(|e| e.to_string())?;

        // If paused while queued or revision_requested, restore directly; if paused mid-attempt, re-queue active phase cleanly
        let next_status = match prev.as_deref() {
            Some("reviewing") => "reviewing",
            Some("revision_requested") => "revision_requested",
            _ => "queued",
        };
        let now = Utc::now().to_rfc3339();
        let mut tx = self.pool.begin().await.map_err(|e| e.to_string())?;
        sqlx::query(
            "UPDATE tasks
             SET status = ?2, paused_previous_status = NULL, updated_at = ?3
             WHERE id = ?1",
        )
        .bind(task_id)
        .bind(next_status)
        .bind(&now)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

        let evt = EventHub::record_in_tx(
            &mut tx,
            NewEvent {
                event_id: None,
                timestamp: Some(now),
                event_type: "task.resumed".to_string(),
                category: "task".to_string(),
                source: "control_plane.operator".to_string(),
                correlation_id: task.correlation_id,
                task_id: Some(task_id.to_string()),
                attempt_id: None,
                agent_id: None,
                severity: "info".to_string(),
                summary: format!("Task '{}' resumed -> {}", task.title, next_status),
                payload: serde_json::json!({ "resumed_status": next_status }),
            },
        )
        .await
        .map_err(|e| e.to_string())?;
        tx.commit().await.map_err(|e| e.to_string())?;
        self.events.broadcast_committed(evt);

        self.get_task(task_id)
            .await
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Task not found".to_string())
    }

    pub async fn retry_task(&self, task_id: &str) -> Result<TaskSummary, String> {
        let Some(task) = self.get_task(task_id).await.map_err(|e| e.to_string())? else {
            return Err("Task not found".to_string());
        };
        if !matches!(task.status.as_str(), "failed" | "cancelled") {
            return Err(format!(
                "Only failed or cancelled tasks can be retried (current status='{}')",
                task.status
            ));
        }

        if task.isolated_worktree_path.is_some() {
            let _ = self.rollback_task_workspace(task_id).await;
        }

        let now = Utc::now().to_rfc3339();
        let mut tx = self.pool.begin().await.map_err(|e| e.to_string())?;
        sqlx::query(
            "UPDATE approvals SET status = 'cancelled', decided_at = ?2
             WHERE task_id = ?1 AND status = 'pending'",
        )
        .bind(task_id)
        .bind(&now)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
        sqlx::query(
            "UPDATE tasks
             SET status = 'queued',
                 paused_previous_status = NULL,
                 assigned_agent_id = NULL,
                 isolated_worktree_path = NULL,
                 current_revision = 0,
                 failure_code = NULL,
                 failure_message = NULL,
                 final_summary = NULL,
                 completed_at = NULL,
                 updated_at = ?2
             WHERE id = ?1",
        )
        .bind(task_id)
        .bind(&now)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

        let evt = EventHub::record_in_tx(
            &mut tx,
            NewEvent {
                event_id: None,
                timestamp: Some(now),
                event_type: "task.state_changed".to_string(),
                category: "task".to_string(),
                source: "control_plane.operator".to_string(),
                correlation_id: task.correlation_id,
                task_id: Some(task_id.to_string()),
                attempt_id: None,
                agent_id: None,
                severity: "info".to_string(),
                summary: format!(
                    "Operator re-queued task '{}' for a fresh execution run",
                    task.title
                ),
                payload: serde_json::json!({
                    "previous_status": task.status,
                    "status": "queued",
                    "current_revision": 0,
                }),
            },
        )
        .await
        .map_err(|e| e.to_string())?;
        tx.commit().await.map_err(|e| e.to_string())?;
        self.events.broadcast_committed(evt);

        self.get_task(task_id)
            .await
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Task not found".to_string())
    }

    pub async fn cancel_task(
        &self,
        task_id: &str,
        reason: &str,
    ) -> Result<(TaskSummary, Vec<String>), String> {
        let Some(task) = self.get_task(task_id).await.map_err(|e| e.to_string())? else {
            return Err("Task not found".to_string());
        };
        if matches!(task.status.as_str(), "completed" | "failed" | "cancelled") {
            return Ok((task, Vec::new()));
        }

        let active_attempts: Vec<String> = sqlx::query_scalar(
            "SELECT id FROM task_attempts
             WHERE task_id = ?1 AND status IN ('dispatched', 'running', 'waiting_approval')",
        )
        .bind(task_id)
        .fetch_all(&self.pool)
        .await
        .map_err(|e| e.to_string())?;

        let now = Utc::now().to_rfc3339();
        let mut tx = self.pool.begin().await.map_err(|e| e.to_string())?;

        sqlx::query(
            "UPDATE tasks
             SET status = 'cancelled',
                 failure_code = 'CANCELLED_BY_OPERATOR',
                 failure_message = ?2,
                 completed_at = ?3,
                 updated_at = ?3
             WHERE id = ?1",
        )
        .bind(task_id)
        .bind(reason)
        .bind(&now)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

        sqlx::query(
            "UPDATE task_attempts
             SET status = 'cancelled', ended_at = ?2, error_code = 'CANCELLED'
             WHERE task_id = ?1 AND status IN ('dispatched', 'running', 'waiting_approval')",
        )
        .bind(task_id)
        .bind(&now)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

        sqlx::query(
            "UPDATE approvals SET status = 'cancelled', decided_at = ?2
             WHERE task_id = ?1 AND status = 'pending'",
        )
        .bind(task_id)
        .bind(&now)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

        sqlx::query(
            "UPDATE agents
             SET status = 'idle',
                 current_task_id = NULL,
                 current_attempt_id = NULL,
                 current_provider = NULL,
                 current_model = NULL,
                 current_operation = NULL,
                 started_operation_at = NULL,
                 updated_at = ?2
             WHERE current_task_id = ?1",
        )
        .bind(task_id)
        .bind(&now)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

        let evt = EventHub::record_in_tx(
            &mut tx,
            NewEvent {
                event_id: None,
                timestamp: Some(now),
                event_type: "task.cancelled".to_string(),
                category: "task".to_string(),
                source: "control_plane.operator".to_string(),
                correlation_id: task.correlation_id,
                task_id: Some(task_id.to_string()),
                attempt_id: None,
                agent_id: task.assigned_agent_id,
                severity: "warn".to_string(),
                summary: format!("Task '{}' cancelled: {}", task.title, reason),
                payload: serde_json::json!({
                    "cancelled_attempts": active_attempts,
                    "reason": reason,
                }),
            },
        )
        .await
        .map_err(|e| e.to_string())?;

        tx.commit().await.map_err(|e| e.to_string())?;
        self.events.broadcast_committed(evt);

        let updated = self
            .get_task(task_id)
            .await
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Task not found".to_string())?;
        Ok((updated, active_attempts))
    }

    pub async fn emergency_stop_all(&self) -> Result<Vec<String>, String> {
        let active_task_ids: Vec<String> = sqlx::query_scalar(
            "SELECT id FROM tasks WHERE status NOT IN ('completed', 'failed', 'cancelled')",
        )
        .fetch_all(&self.pool)
        .await
        .map_err(|e| e.to_string())?;

        let mut all_attempts = Vec::new();
        for tid in &active_task_ids {
            if let Ok((_, attempts)) = self
                .cancel_task(tid, "Emergency stop triggered by operator")
                .await
            {
                all_attempts.extend(attempts);
            }
        }

        let _ = self
            .events
            .emit(NewEvent {
                event_id: None,
                timestamp: None,
                event_type: "system.emergency_stop".to_string(),
                category: "system".to_string(),
                source: "control_plane.operator".to_string(),
                correlation_id: format!("cor_{}", Uuid::new_v4()),
                task_id: None,
                attempt_id: None,
                agent_id: None,
                severity: "error".to_string(),
                summary: format!(
                    "EMERGENCY STOP executed: cancelled {} active task(s)",
                    active_task_ids.len()
                ),
                payload: serde_json::json!({
                    "cancelled_tasks": active_task_ids,
                    "cancelled_attempts": all_attempts,
                }),
            })
            .await;

        Ok(all_attempts)
    }

    /// Creates an isolated Git workspace under `data/workspaces/<task_id>`:
    /// - Uses `git worktree add` if target_workspace_path is a Git repo with a valid HEAD commit.
    /// - Otherwise creates an isolated Git snapshot repository of the target workspace so
    ///   `git diff`, `git status`, and rollback work uniformly on every directory.
    pub async fn prepare_isolated_workspace(
        &self,
        task: &TaskSummary,
    ) -> Result<(String, String, String, bool), String> {
        if let (Some(ref existing_wt), Some(ref branch), Some(ref sha)) = (
            &task.isolated_worktree_path,
            &task.git_branch_name,
            &task.base_commit_sha,
        ) {
            if Path::new(existing_wt).exists() {
                return Ok((
                    existing_wt.clone(),
                    branch.clone(),
                    sha.clone(),
                    task.is_git_worktree,
                ));
            }
        }

        let short_id: String = task.id.trim_start_matches("tsk_").chars().take(8).collect();
        let branch_name = format!("agent/task-{short_id}");
        let worktree_dir = self.config.workspaces_dir.join(&task.id);
        if worktree_dir.exists() {
            let _ = fs::remove_dir_all(&worktree_dir);
        }

        let target_path = PathBuf::from(&task.target_workspace_path);
        let canonical_target = target_path
            .canonicalize()
            .unwrap_or_else(|_| target_path.clone());
        let toplevel_check = Command::new("git")
            .args(["rev-parse", "--show-toplevel"])
            .current_dir(&target_path)
            .output();
        let is_exact_git_root = toplevel_check
            .ok()
            .filter(|o| o.status.success())
            .and_then(|o| {
                let raw = String::from_utf8_lossy(&o.stdout).trim().to_string();
                PathBuf::from(raw).canonicalize().ok()
            })
            .map(|git_root| git_root == canonical_target)
            .unwrap_or(false);

        let head_check = if is_exact_git_root {
            Command::new("git")
                .args(["rev-parse", "--verify", "HEAD"])
                .current_dir(&target_path)
                .output()
                .ok()
        } else {
            None
        };

        let (base_sha, is_git_worktree) = match head_check {
            Some(out) if out.status.success() => {
                let sha = String::from_utf8_lossy(&out.stdout).trim().to_string();
                let wt_str = strip_verbatim_prefix(&worktree_dir);
                let _ = Command::new("git")
                    .args(["branch", "-D", &branch_name])
                    .current_dir(&target_path)
                    .output();
                let add_out = Command::new("git")
                    .args(["worktree", "add", "-b", &branch_name, &wt_str, "HEAD"])
                    .current_dir(&target_path)
                    .output()
                    .map_err(|e| format!("Failed to spawn git worktree add: {e}"))?;

                if add_out.status.success() {
                    (sha, true)
                } else {
                    // Fallback to isolated snapshot repo if worktree add fails (e.g., submodule or lock)
                    let snap_sha =
                        create_isolated_git_snapshot(&target_path, &worktree_dir, &branch_name)?;
                    (snap_sha, false)
                }
            }
            _ => {
                let snap_sha =
                    create_isolated_git_snapshot(&target_path, &worktree_dir, &branch_name)?;
                (snap_sha, false)
            }
        };

        let _ = fs::create_dir_all(worktree_dir.join(".agent-tmp"));
        let wt_display = strip_verbatim_prefix(&worktree_dir);
        let now = Utc::now().to_rfc3339();

        sqlx::query(
            "UPDATE tasks
             SET isolated_worktree_path = ?2,
                 git_branch_name = ?3,
                 base_commit_sha = ?4,
                 is_git_worktree = ?5,
                 started_at = COALESCE(started_at, ?6),
                 updated_at = ?6
             WHERE id = ?1",
        )
        .bind(&task.id)
        .bind(&wt_display)
        .bind(&branch_name)
        .bind(&base_sha)
        .bind(if is_git_worktree { 1_i64 } else { 0_i64 })
        .bind(&now)
        .execute(&self.pool)
        .await
        .map_err(|e| e.to_string())?;

        Ok((wt_display, branch_name, base_sha, is_git_worktree))
    }

    pub fn compute_authoritative_git_diff(
        worktree_path: &str,
        base_commit_sha: &str,
    ) -> Result<String, String> {
        let wt = Path::new(worktree_path);
        if !wt.exists() {
            return Ok(String::new());
        }
        // Mark untracked non-ignored files with intent-to-add so new files show in git diff
        let _ = Command::new("git")
            .args(["add", "-N", "--", ".", ":!.agent-tmp"])
            .current_dir(wt)
            .output();

        let out = Command::new("git")
            .args(["diff", base_commit_sha, "--", ".", ":!.agent-tmp"])
            .current_dir(wt)
            .output()
            .map_err(|e| format!("Failed to compute git diff: {e}"))?;

        Ok(String::from_utf8_lossy(&out.stdout).to_string())
    }

    pub async fn rollback_task_workspace(&self, task_id: &str) -> Result<TaskSummary, String> {
        let Some(task) = self.get_task(task_id).await.map_err(|e| e.to_string())? else {
            return Err("Task not found".to_string());
        };
        if matches!(task.status.as_str(), "building" | "reviewing") {
            return Err("Cancel active task execution before rolling back workspace".to_string());
        }

        if let Some(ref wt) = task.isolated_worktree_path {
            let wt_path = Path::new(wt);
            if task.is_git_worktree {
                let target_path = Path::new(&task.target_workspace_path);
                let _ = Command::new("git")
                    .args(["worktree", "remove", "--force", wt])
                    .current_dir(target_path)
                    .output();
                if let Some(ref branch) = task.git_branch_name {
                    let _ = Command::new("git")
                        .args(["branch", "-D", branch])
                        .current_dir(target_path)
                        .output();
                }
            }
            if wt_path.exists() {
                for wait_ms in [0_u64, 150, 400] {
                    if wait_ms > 0 {
                        tokio::time::sleep(std::time::Duration::from_millis(wait_ms)).await;
                    }
                    if fs::remove_dir_all(wt_path).is_ok() {
                        break;
                    }
                }
            }
        }

        let now = Utc::now().to_rfc3339();
        let mut tx = self.pool.begin().await.map_err(|e| e.to_string())?;
        sqlx::query(
            "UPDATE tasks
             SET isolated_worktree_path = NULL,
                 updated_at = ?2
             WHERE id = ?1",
        )
        .bind(task_id)
        .bind(&now)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

        let evt = EventHub::record_in_tx(
            &mut tx,
            NewEvent {
                event_id: None,
                timestamp: Some(now),
                event_type: "task.rolled_back".to_string(),
                category: "task".to_string(),
                source: "control_plane.tasks".to_string(),
                correlation_id: task.correlation_id,
                task_id: Some(task_id.to_string()),
                attempt_id: None,
                agent_id: None,
                severity: "warn".to_string(),
                summary: format!("Rolled back isolated workspace for task '{}'", task.title),
                payload: serde_json::json!({ "branch": task.git_branch_name }),
            },
        )
        .await
        .map_err(|e| e.to_string())?;
        tx.commit().await.map_err(|e| e.to_string())?;
        self.events.broadcast_committed(evt);

        self.get_task(task_id)
            .await
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Task not found".to_string())
    }

    pub async fn apply_approved_worktree_changes(
        &self,
        task_id: &str,
    ) -> Result<Vec<String>, String> {
        let Some(task) = self.get_task(task_id).await.map_err(|e| e.to_string())? else {
            return Err("Task not found".to_string());
        };
        let (Some(ref wt), Some(ref base_sha)) =
            (&task.isolated_worktree_path, &task.base_commit_sha)
        else {
            return Ok(Vec::new());
        };

        let wt_path = Path::new(wt);
        let target_root = validate_target_workspace_path(&task.target_workspace_path)?;
        let _ = Command::new("git")
            .args(["add", "-N", "--", ".", ":!.agent-tmp"])
            .current_dir(wt_path)
            .output();

        let status_out = Command::new("git")
            .args(["diff", "--name-status", base_sha, "--", ".", ":!.agent-tmp"])
            .current_dir(wt_path)
            .output()
            .map_err(|e| format!("Failed to inspect worktree changes: {e}"))?;

        let mut applied_files = Vec::new();
        for line in String::from_utf8_lossy(&status_out.stdout).lines() {
            let parts: Vec<&str> = line.split('\t').collect();
            if parts.len() < 2 {
                continue;
            }
            let status_code = parts[0].trim();
            let rel = parts[1].trim();
            if rel.is_empty()
                || rel.contains("..")
                || rel.starts_with(".git")
                || rel.starts_with(".env")
                || rel.starts_with(".agent-tmp")
            {
                continue;
            }
            let src = wt_path.join(rel);
            let dst = target_root.join(rel);
            if status_code.starts_with('D') {
                if dst.exists() && dst.starts_with(&target_root) {
                    let _ = fs::remove_file(&dst);
                    applied_files.push(format!("deleted:{rel}"));
                }
            } else if src.is_file() {
                if let Some(parent) = dst.parent() {
                    let _ = fs::create_dir_all(parent);
                }
                fs::copy(&src, &dst)
                    .map_err(|e| format!("Failed copying '{rel}' to target workspace: {e}"))?;
                applied_files.push(rel.to_string());
            }
        }
        Ok(applied_files)
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn store_artifact(
        &self,
        task_id: &str,
        correlation_id: &str,
        attempt_id: Option<&str>,
        producer_agent_id: Option<&str>,
        artifact_type: &str,
        name: &str,
        relative_path: Option<&str>,
        mime_type: &str,
        content: &[u8],
        summary: Value,
    ) -> Result<ArtifactRecord, String> {
        let id = format!("art_{}", Uuid::new_v4());
        let task_art_dir = self.config.artifacts_dir.join(task_id);
        fs::create_dir_all(&task_art_dir).map_err(|e| e.to_string())?;

        let safe_name: String = name
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        let disk_path = task_art_dir.join(format!("{id}_{safe_name}"));
        fs::write(&disk_path, content).map_err(|e| e.to_string())?;

        let sha = sha256_hex(content);
        let size_bytes = content.len() as i64;
        let now = Utc::now().to_rfc3339();
        let summary_str = serde_json::to_string(&summary).unwrap_or_else(|_| "{}".into());
        let storage_str = strip_verbatim_prefix(&disk_path);

        let mut tx = self.pool.begin().await.map_err(|e| e.to_string())?;
        sqlx::query(
            "INSERT INTO artifacts (
                id, task_id, attempt_id, producer_agent_id, artifact_type,
                name, relative_path, storage_path, mime_type, size_bytes,
                sha256_hex, summary_json, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
        )
        .bind(&id)
        .bind(task_id)
        .bind(attempt_id)
        .bind(producer_agent_id)
        .bind(artifact_type)
        .bind(name)
        .bind(relative_path)
        .bind(&storage_str)
        .bind(mime_type)
        .bind(size_bytes)
        .bind(&sha)
        .bind(&summary_str)
        .bind(&now)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

        let evt = EventHub::record_in_tx(
            &mut tx,
            NewEvent {
                event_id: None,
                timestamp: Some(now.clone()),
                event_type: "artifact.created".to_string(),
                category: "artifact".to_string(),
                source: "control_plane.artifacts".to_string(),
                correlation_id: correlation_id.to_string(),
                task_id: Some(task_id.to_string()),
                attempt_id: attempt_id.map(ToString::to_string),
                agent_id: producer_agent_id.map(ToString::to_string),
                severity: "info".to_string(),
                summary: format!(
                    "Artifact recorded: {} ({}, {} bytes)",
                    name, artifact_type, size_bytes
                ),
                payload: serde_json::json!({
                    "artifact_id": id,
                    "artifact_type": artifact_type,
                    "name": name,
                    "size_bytes": size_bytes,
                    "sha256_hex": sha,
                }),
            },
        )
        .await
        .map_err(|e| e.to_string())?;

        tx.commit().await.map_err(|e| e.to_string())?;
        self.events.broadcast_committed(evt);

        Ok(ArtifactRecord {
            id,
            task_id: task_id.to_string(),
            attempt_id: attempt_id.map(ToString::to_string),
            producer_agent_id: producer_agent_id.map(ToString::to_string),
            artifact_type: artifact_type.to_string(),
            name: name.to_string(),
            relative_path: relative_path.map(ToString::to_string),
            mime_type: mime_type.to_string(),
            size_bytes,
            sha256_hex: sha,
            summary,
            created_at: now,
        })
    }

    pub async fn list_task_artifacts(
        &self,
        task_id: &str,
    ) -> Result<Vec<ArtifactRecord>, sqlx::Error> {
        let rows =
            sqlx::query("SELECT * FROM artifacts WHERE task_id = ?1 ORDER BY created_at ASC")
                .bind(task_id)
                .fetch_all(&self.pool)
                .await?;

        Ok(rows
            .iter()
            .map(|r| ArtifactRecord {
                id: r.get("id"),
                task_id: r.get("task_id"),
                attempt_id: r.get("attempt_id"),
                producer_agent_id: r.get("producer_agent_id"),
                artifact_type: r.get("artifact_type"),
                name: r.get("name"),
                relative_path: r.get("relative_path"),
                mime_type: r.get("mime_type"),
                size_bytes: r.get("size_bytes"),
                sha256_hex: r.get("sha256_hex"),
                summary: r
                    .get::<Option<String>, _>("summary_json")
                    .and_then(|s| serde_json::from_str(&s).ok())
                    .unwrap_or_else(|| serde_json::json!({})),
                created_at: r.get("created_at"),
            })
            .collect())
    }

    pub async fn read_artifact_content(
        &self,
        artifact_id: &str,
    ) -> Result<Option<(ArtifactRecord, String)>, String> {
        let row = sqlx::query("SELECT * FROM artifacts WHERE id = ?1")
            .bind(artifact_id)
            .fetch_optional(&self.pool)
            .await
            .map_err(|e| e.to_string())?;

        let Some(r) = row else {
            return Ok(None);
        };
        let storage_path: String = r.get("storage_path");
        let bytes = fs::read(&storage_path)
            .map_err(|e| format!("Failed reading artifact content on disk: {e}"))?;
        let text = String::from_utf8_lossy(&bytes).to_string();

        let record = ArtifactRecord {
            id: r.get("id"),
            task_id: r.get("task_id"),
            attempt_id: r.get("attempt_id"),
            producer_agent_id: r.get("producer_agent_id"),
            artifact_type: r.get("artifact_type"),
            name: r.get("name"),
            relative_path: r.get("relative_path"),
            mime_type: r.get("mime_type"),
            size_bytes: r.get("size_bytes"),
            sha256_hex: r.get("sha256_hex"),
            summary: r
                .get::<Option<String>, _>("summary_json")
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_else(|| serde_json::json!({})),
            created_at: r.get("created_at"),
        };
        Ok(Some((record, text)))
    }

    pub fn map_task_row(r: &sqlx::sqlite::SqliteRow) -> TaskSummary {
        let crit_str: String = r.get("acceptance_criteria_json");
        let req_caps_str: String = r
            .try_get("required_capabilities_json")
            .unwrap_or_else(|_| "[]".to_string());
        TaskSummary {
            id: r.get("id"),
            idempotency_key: r.get("idempotency_key"),
            title: r.get("title"),
            description: r.get("description"),
            acceptance_criteria: serde_json::from_str(&crit_str).unwrap_or_default(),
            status: r.get("status"),
            task_mode: r
                .try_get("task_mode")
                .unwrap_or_else(|_| "workspace_mutation".to_string()),
            assignment_mode: r
                .try_get("assignment_mode")
                .unwrap_or_else(|_| "manual".to_string()),
            required_capabilities: serde_json::from_str(&req_caps_str).unwrap_or_default(),
            matched_score_summary: r.try_get("matched_score_summary").ok().flatten(),
            assigned_agent_id: r.get("assigned_agent_id"),
            builder_agent_id: r
                .try_get("builder_agent_id")
                .unwrap_or_else(|_| "builder".to_string()),
            reviewer_agent_id: r
                .try_get("reviewer_agent_id")
                .unwrap_or_else(|_| "reviewer".to_string()),
            privacy_level: r.get("privacy_level"),
            complexity_hint: r.get("complexity_hint"),
            preferred_provider: r.get("preferred_provider"),
            preferred_model: r.get("preferred_model"),
            target_workspace_path: r.get("target_workspace_path"),
            isolated_worktree_path: r.get("isolated_worktree_path"),
            git_branch_name: r.get("git_branch_name"),
            base_commit_sha: r.get("base_commit_sha"),
            is_git_worktree: r.get::<i64, _>("is_git_worktree") != 0,
            current_revision: r.get("current_revision"),
            max_revisions: r.get("max_revisions"),
            max_turns_per_attempt: r.get("max_turns_per_attempt"),
            timeout_seconds: r.get("timeout_seconds"),
            budget_usd: r.get("budget_usd"),
            spent_est_usd: r.get("spent_est_usd"),
            correlation_id: r.get("correlation_id"),
            failure_code: r.get("failure_code"),
            failure_message: r.get("failure_message"),
            final_summary: r.get("final_summary"),
            created_at: r.get("created_at"),
            updated_at: r.get("updated_at"),
            started_at: r.get("started_at"),
            completed_at: r.get("completed_at"),
        }
    }
}

// Keep unused-import cleanliness while re-exporting helper history type if needed
const _: Option<AgentAttemptHistoryItem> = None;
const _: Option<AgentService> = None;

pub fn strip_verbatim_prefix(p: &Path) -> String {
    let s = p.to_string_lossy().to_string();
    s.strip_prefix(r"\\?\").unwrap_or(&s).to_string()
}

fn create_isolated_git_snapshot(
    source_root: &Path,
    dest_worktree: &Path,
    branch_name: &str,
) -> Result<String, String> {
    fs::create_dir_all(dest_worktree).map_err(|e| e.to_string())?;
    copy_filtered_workspace(source_root, dest_worktree, 0)?;

    let run_git = |args: &[&str]| -> Result<String, String> {
        let out = Command::new("git")
            .args(args)
            .current_dir(dest_worktree)
            .output()
            .map_err(|e| format!("git {:?} failed to execute: {e}", args))?;
        if !out.status.success() {
            return Err(format!(
                "git {:?} exited {}: {}",
                args,
                out.status,
                String::from_utf8_lossy(&out.stderr)
            ));
        }
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    };

    run_git(&["init", "-b", "main"])?;
    run_git(&["config", "user.email", "control-room@local"])?;
    run_git(&["config", "user.name", "Hybrid Agent Control Room"])?;
    run_git(&["add", "-A"])?;
    run_git(&[
        "commit",
        "--allow-empty",
        "-m",
        "Isolated workspace baseline snapshot",
    ])?;
    let sha = run_git(&["rev-parse", "HEAD"])?;
    run_git(&["checkout", "-b", branch_name])?;
    Ok(sha)
}

fn copy_filtered_workspace(src: &Path, dst: &Path, depth: usize) -> Result<(), String> {
    if depth > 12 {
        return Ok(());
    }
    let excluded = [
        ".git",
        "node_modules",
        "target",
        ".venv",
        "venv",
        "data",
        "dist",
        "__pycache__",
        ".pytest_cache",
        ".ruff_cache",
        ".agent-tmp",
    ];

    let entries = fs::read_dir(src).map_err(|e| e.to_string())?;
    for entry in entries.flatten() {
        let file_name = entry.file_name();
        let name_str = file_name.to_string_lossy();
        if excluded.contains(&name_str.as_ref())
            || name_str == ".env"
            || (name_str.starts_with(".env.") && name_str != ".env.example")
        {
            continue;
        }
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() {
            // Never follow or copy symlinks/junctions into isolated sandbox
            continue;
        }
        let target = dst.join(&file_name);
        if ft.is_dir() {
            fs::create_dir_all(&target).map_err(|e| e.to_string())?;
            copy_filtered_workspace(&entry.path(), &target, depth + 1)?;
        } else if ft.is_file() {
            // Skip oversized binary blobs > 10MB when snapshotting
            if let Ok(meta) = entry.metadata() {
                if meta.len() <= 10 * 1024 * 1024 {
                    let _ = fs::copy(entry.path(), &target);
                }
            }
        }
    }
    Ok(())
}
