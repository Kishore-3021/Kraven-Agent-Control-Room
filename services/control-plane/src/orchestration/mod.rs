use std::sync::Arc;
use std::time::Duration;

use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{Row, SqlitePool};
use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;
use tracing::{error, info, warn};
use uuid::Uuid;

use crate::agents::AgentService;
use crate::approvals::{ApprovalService, CreateApprovalInput};
use crate::config::AppConfig;
use crate::events::{EventHub, NewEvent};
use crate::memory::{MemoryCreateInput, MemoryService};
use crate::models::{ModelService, RoutingInput};
use crate::monitoring::MonitoringService;
use crate::tasks::{TaskService, TaskSummary};

#[derive(Debug, Clone, Deserialize)]
pub struct RuntimeTelemetryItem {
    pub event_id: Option<String>,
    pub timestamp: Option<String>,
    pub event_type: String,
    pub category: String,
    pub source: String,
    pub correlation_id: String,
    pub task_id: Option<String>,
    pub attempt_id: Option<String>,
    pub agent_id: Option<String>,
    pub severity: String,
    pub summary: String,
    #[serde(default)]
    pub payload: Value,
    pub model_request: Option<ModelRequestTelemetry>,
    pub tool_execution: Option<ToolExecutionTelemetry>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ModelRequestTelemetry {
    pub id: Option<String>,
    pub turn_number: i64,
    pub provider: String,
    pub model_name: String,
    pub status: String,
    pub latency_ms: i64,
    pub prompt_tokens: Option<i64>,
    pub completion_tokens: Option<i64>,
    pub thinking_tokens: Option<i64>,
    pub total_tokens: Option<i64>,
    pub error_code: Option<String>,
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ToolExecutionTelemetry {
    pub id: Option<String>,
    pub turn_number: i64,
    pub tool_name: String,
    pub arguments_redacted: Value,
    pub status: String,
    pub exit_code: Option<i64>,
    pub duration_ms: i64,
    pub output_preview: Option<String>,
    pub approval_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AttemptCompletionPayload {
    pub status: String, // "succeeded" | "failed" | "cancelled"
    pub turn_count: i64,
    pub decision_summary: String,
    pub builder_report: Option<Value>,
    pub reviewer_report: Option<Value>,
    pub error_code: Option<String>,
    pub error_message: Option<String>,
}

#[derive(Clone)]
pub struct Orchestrator {
    pool: SqlitePool,
    config: AppConfig,
    events: EventHub,
    tasks: TaskService,
    models: ModelService,
    memory: MemoryService,
    approvals: ApprovalService,
    monitoring: MonitoringService,
    http: reqwest::Client,
    wake: Arc<Notify>,
}

impl Orchestrator {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        pool: SqlitePool,
        config: AppConfig,
        events: EventHub,
        tasks: TaskService,
        models: ModelService,
        memory: MemoryService,
        approvals: ApprovalService,
        monitoring: MonitoringService,
    ) -> Self {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            .build()
            .expect("http client");
        Self {
            pool,
            config,
            events,
            tasks,
            models,
            memory,
            approvals,
            monitoring,
            http,
            wake: Arc::new(Notify::new()),
        }
    }

    pub fn notify_work(&self) {
        self.wake.notify_one();
    }

    pub fn spawn_background_loops(&self, cancel: CancellationToken) {
        let sched = self.clone();
        let sched_cancel = cancel.clone();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = sched_cancel.cancelled() => break,
                    _ = sched.wake.notified() => {},
                    _ = tokio::time::sleep(Duration::from_millis(400)) => {},
                }
                if let Err(e) = sched.tick_scheduler().await {
                    error!(error = %e, "Scheduler tick error");
                }
            }
        });

        let watchdog = self.clone();
        let wd_cancel = cancel.clone();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = wd_cancel.cancelled() => break,
                    _ = tokio::time::sleep(Duration::from_secs(5)) => {},
                }
                if let Err(e) = watchdog.tick_watchdog().await {
                    warn!(error = %e, "Watchdog tick warning");
                }
            }
        });

        let prober = self.monitoring.clone();
        tokio::spawn(async move {
            loop {
                let _ = prober.probe_dependencies().await;
                tokio::select! {
                    _ = cancel.cancelled() => break,
                    _ = tokio::time::sleep(Duration::from_secs(15)) => {},
                }
            }
        });
    }

    pub async fn notify_runtime_cancel(&self, attempt_id: &str) {
        let url = format!(
            "{}/internal/v1/executions/{}/cancel",
            self.config.agent_runtime_url, attempt_id
        );
        let _ = self
            .http
            .post(&url)
            .header("X-Internal-Token", &self.config.internal_token)
            .send()
            .await;
    }

    pub async fn forward_approval_decision(
        &self,
        approval: &crate::approvals::ApprovalRecord,
    ) -> Result<(), String> {
        if approval.action_type == "merge_worktree" {
            let Some(task) = self
                .tasks
                .get_task(&approval.task_id)
                .await
                .map_err(|e| e.to_string())?
            else {
                return Err("Task not found".to_string());
            };
            let now = Utc::now().to_rfc3339();
            if approval.status == "approved" {
                let applied = self.tasks.apply_approved_worktree_changes(&task.id).await?;
                let mut tx = self.pool.begin().await.map_err(|e| e.to_string())?;
                sqlx::query(
                    "UPDATE tasks
                     SET status = 'completed',
                         final_summary = COALESCE(final_summary, 'Verified by Reviewer and merged with operator approval.'),
                         completed_at = ?2,
                         updated_at = ?2
                     WHERE id = ?1",
                )
                .bind(&task.id)
                .bind(&now)
                .execute(&mut *tx)
                .await
                .map_err(|e| e.to_string())?;

                let evt = EventHub::record_in_tx(
                    &mut tx,
                    NewEvent {
                        event_id: None,
                        timestamp: Some(now),
                        event_type: "task.completed".to_string(),
                        category: "task".to_string(),
                        source: "control_plane.orchestrator".to_string(),
                        correlation_id: task.correlation_id,
                        task_id: Some(task.id.clone()),
                        attempt_id: None,
                        agent_id: None,
                        severity: "info".to_string(),
                        summary: format!(
                            "Task '{}' completed and {} file(s) applied to target workspace",
                            task.title,
                            applied.len()
                        ),
                        payload: serde_json::json!({ "applied_files": applied }),
                    },
                )
                .await
                .map_err(|e| e.to_string())?;
                tx.commit().await.map_err(|e| e.to_string())?;
                self.events.broadcast_committed(evt);
            } else {
                // Operator rejected merge -> mark cancelled cleanly while preserving worktree for inspection
                let _ = self
                    .tasks
                    .cancel_task(
                        &task.id,
                        approval
                            .decision_note
                            .as_deref()
                            .unwrap_or("Operator rejected merge approval"),
                    )
                    .await?;
            }
            return Ok(());
        }

        if let Some(ref attempt_id) = approval.attempt_id {
            let url = format!(
                "{}/internal/v1/executions/{}/approval-decision",
                self.config.agent_runtime_url, attempt_id
            );
            let _ = self
                .http
                .post(&url)
                .header("X-Internal-Token", &self.config.internal_token)
                .json(&serde_json::json!({
                    "approval_id": approval.id,
                    "decision": approval.status,
                    "action_sha256": approval.action_sha256,
                    "note": approval.decision_note,
                }))
                .send()
                .await;
        }
        Ok(())
    }

    pub async fn tick_scheduler(&self) -> Result<(), String> {
        // Count active running attempts so we never overload the 8GB VRAM host
        let active_count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM task_attempts WHERE status IN ('dispatched', 'running', 'waiting_approval')",
        )
        .fetch_one(&self.pool)
        .await
        .map_err(|e| e.to_string())?;

        if active_count >= 2 {
            return Ok(());
        }

        // Find next eligible task:
        // 1. A task in 'reviewing' without an active review attempt
        // 2. A task in 'revision_requested'
        // 3. A task in 'queued'
        let next_row = sqlx::query(
            "SELECT * FROM tasks
             WHERE status IN ('reviewing', 'revision_requested', 'queued')
               AND NOT EXISTS (
                   SELECT 1 FROM task_attempts ta
                   WHERE ta.task_id = tasks.id
                     AND ta.status IN ('dispatched', 'running', 'waiting_approval')
               )
             ORDER BY CASE status
                 WHEN 'reviewing' THEN 0
                 WHEN 'revision_requested' THEN 1
                 ELSE 2
             END, created_at ASC
             LIMIT 1",
        )
        .fetch_optional(&self.pool)
        .await
        .map_err(|e| e.to_string())?;

        let Some(row) = next_row else {
            return Ok(());
        };
        let task = TaskService::map_task_row(&row);
        self.dispatch_next_phase_for_task(task).await
    }

    async fn dispatch_next_phase_for_task(&self, task: TaskSummary) -> Result<(), String> {
        let phase = if task.status == "reviewing" {
            "review"
        } else {
            "build"
        };
        let agent_id_str = if phase == "review" {
            task.reviewer_agent_id.clone()
        } else {
            task.builder_agent_id.clone()
        };
        let agent_id = agent_id_str.as_str();
        let agent_svc = AgentService::new(self.pool.clone());
        let agent_meta = agent_svc
            .get_agent(agent_id)
            .await
            .map_err(|e| e.to_string())?;
        if let Some(ref meta) = agent_meta {
            if !meta.enabled {
                self.fail_task(
                    &task,
                    "AGENT_DISABLED",
                    &format!("Assigned specialist '{}' is currently disabled", agent_id),
                )
                .await?;
                return Ok(());
            }
        }
        let role_string = agent_meta
            .as_ref()
            .map(|a| a.role.clone())
            .unwrap_or_else(|| {
                if phase == "review" {
                    "REVIEWER".to_string()
                } else {
                    "BUILDER".to_string()
                }
            });
        let role = role_string.as_str();
        let engine_class = agent_meta
            .as_ref()
            .map(|a| a.engine_class.clone())
            .unwrap_or_else(|| {
                if phase == "review" {
                    "independent_auditor".to_string()
                } else {
                    "workspace_producer".to_string()
                }
            });
        let execution_mode = agent_meta
            .as_ref()
            .map(|a| a.execution_mode.clone())
            .unwrap_or_else(|| {
                if phase == "review" {
                    "readonly_audit".to_string()
                } else {
                    "worktree_mutation".to_string()
                }
            });
        let domain = agent_meta
            .as_ref()
            .map(|a| a.domain.clone())
            .unwrap_or_else(|| "software_engineering".to_string());
        let file_scope_globs = agent_meta
            .as_ref()
            .map(|a| a.file_scope_globs.clone())
            .unwrap_or_default();
        let system_directive = agent_meta
            .as_ref()
            .map(|a| a.system_directive.clone())
            .unwrap_or_default();

        // Ensure runtime & providers health snapshot is fresh before routing
        let health = self.monitoring.probe_dependencies().await;
        if health.runtime_status != "healthy" {
            // Do not fail queued tasks immediately while runtime is starting up unless explicitly offline;
            // wait cleanly for runtime availability, or surface status if unreachable.
            return Ok(());
        }

        let providers = self
            .models
            .list_provider_configs()
            .await
            .map_err(|e| e.to_string())?;
        let policy = self
            .models
            .get_routing_policy()
            .await
            .map_err(|e| e.to_string())?;

        let ollama_cfg = providers.iter().find(|p| p.provider == "ollama");
        let gemini_cfg = providers.iter().find(|p| p.provider == "gemini");
        let ollama_available = ollama_cfg
            .map(|c| c.enabled && c.last_health_status == "healthy")
            .unwrap_or(false);
        let gemini_available = gemini_cfg
            .map(|c| c.enabled && self.models.gemini_configured())
            .unwrap_or(false);

        // Enforce 8GB VRAM single-concurrency gate for local Ollama attempts
        let active_ollama: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM task_attempts
             WHERE provider = 'ollama' AND status IN ('dispatched', 'running')",
        )
        .fetch_one(&self.pool)
        .await
        .map_err(|e| e.to_string())?;

        let builder_provider_used: Option<String> = if phase == "review" {
            sqlx::query_scalar(
                "SELECT provider FROM task_attempts
                 WHERE task_id = ?1 AND phase = 'build' AND revision_number = ?2
                 ORDER BY started_at DESC LIMIT 1",
            )
            .bind(&task.id)
            .bind(task.current_revision)
            .fetch_optional(&self.pool)
            .await
            .map_err(|e| e.to_string())?
        } else {
            None
        };

        let remaining_budget = task.budget_usd.map(|b| b - task.spent_est_usd);

        let route = match ModelService::resolve_route_pure(
            &policy,
            &providers,
            &RoutingInput {
                role: role.to_string(),
                privacy_level: task.privacy_level.clone(),
                complexity_hint: task.complexity_hint.clone(),
                preferred_provider: task.preferred_provider.clone(),
                preferred_model: task.preferred_model.clone(),
                builder_provider_used,
                gemini_available,
                ollama_available,
                remaining_budget_usd: remaining_budget,
            },
        ) {
            Ok(r) => r,
            Err(block) => {
                self.fail_task(&task, &block.code, &block.message).await?;
                return Ok(());
            }
        };

        if route.provider == "ollama"
            && (active_ollama as usize) >= policy.ollama_max_concurrent_requests
        {
            // Respect VRAM concurrency limit; wait for active Ollama attempt to finish
            return Ok(());
        }

        // Prepare isolated Git worktree ONLY for workspace_mutation tasks;
        // non-mutating deliverable/audit tasks inspect target_workspace_path strictly read-only.
        let (worktree_path, branch_name, base_sha) = if task.task_mode == "workspace_mutation" {
            match self.tasks.prepare_isolated_workspace(&task).await {
                Ok((wt, br, sha, _)) => (wt, br, sha),
                Err(e) => {
                    self.fail_task(&task, "WORKSPACE_PREPARATION_FAILED", &e)
                        .await?;
                    return Ok(());
                }
            }
        } else {
            let now_start = Utc::now().to_rfc3339();
            let _ = sqlx::query(
                "UPDATE tasks SET started_at = COALESCE(started_at, ?2), updated_at = ?2 WHERE id = ?1",
            )
            .bind(&task.id)
            .bind(&now_start)
            .execute(&self.pool)
            .await;
            (
                task.target_workspace_path.clone(),
                format!("readonly/{}", task.task_mode),
                String::new(),
            )
        };

        let mut allowed_tools: Vec<String> = agent_meta
            .as_ref()
            .map(|a| a.allowed_tools.clone())
            .unwrap_or_default();
        if task.task_mode != "workspace_mutation" || execution_mode != "worktree_mutation" {
            allowed_tools.retain(|t| !crate::agents::MUTATION_TOOLS.contains(&t.as_str()));
        }

        let prior_attempts_count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM task_attempts WHERE task_id = ?1")
                .bind(&task.id)
                .fetch_one(&self.pool)
                .await
                .map_err(|e| e.to_string())?;

        let attempt_id = format!("att_{}", Uuid::new_v4());
        let attempt_number = prior_attempts_count + 1;
        let next_task_status = if phase == "review" {
            "reviewing"
        } else {
            "building"
        };

        // Load prior reviewer findings when Builder is running a revision
        let prior_findings: Vec<Value> = if phase == "build" && task.current_revision > 0 {
            let last_rev_report: Option<String> = sqlx::query_scalar(
                "SELECT report_json FROM task_attempts
                 WHERE task_id = ?1 AND phase = 'review' AND status = 'succeeded'
                 ORDER BY started_at DESC LIMIT 1",
            )
            .bind(&task.id)
            .fetch_optional(&self.pool)
            .await
            .map_err(|e| e.to_string())?
            .flatten();

            last_rev_report
                .and_then(|s| serde_json::from_str::<Value>(&s).ok())
                .and_then(|v| v.get("findings").and_then(|f| f.as_array()).cloned())
                .unwrap_or_default()
        } else {
            Vec::new()
        };

        // For REVIEWER / Independent Auditor, inject authoritative git diff (for worktree tasks)
        // or the synthesized Deliverable Artifact (for deliverable/audit tasks) + producer report
        let (authoritative_diff, builder_report_for_review) = if phase == "review" {
            let b_rep: Option<Value> = sqlx::query_scalar::<_, Option<String>>(
                "SELECT report_json FROM task_attempts
                 WHERE task_id = ?1 AND phase = 'build' AND revision_number = ?2
                 ORDER BY started_at DESC LIMIT 1",
            )
            .bind(&task.id)
            .bind(task.current_revision)
            .fetch_optional(&self.pool)
            .await
            .map_err(|e| e.to_string())?
            .flatten()
            .and_then(|s| serde_json::from_str(&s).ok());

            let diff_or_deliverable =
                if task.task_mode == "workspace_mutation" && !base_sha.is_empty() {
                    TaskService::compute_authoritative_git_diff(&worktree_path, &base_sha)
                        .unwrap_or_default()
                } else {
                    b_rep
                        .as_ref()
                        .and_then(|v| v.get("deliverable_markdown").and_then(|d| d.as_str()))
                        .map(|md| {
                            format!("[DELIVERABLE ARTIFACT UNDER REVIEW — NO GIT MUTATION]\n{md}")
                        })
                        .unwrap_or_else(|| {
                            "[READ-ONLY / DELIVERABLE TASK — EVALUATE STRUCTURED REPORT & EVIDENCE]"
                                .to_string()
                        })
                };
            (Some(diff_or_deliverable), b_rep)
        } else {
            (None, None)
        };

        let memory_context = self
            .memory
            .retrieve_context_for_agent(agent_id)
            .await
            .unwrap_or_default();

        let now = Utc::now().to_rfc3339();
        let mut tx = self.pool.begin().await.map_err(|e| e.to_string())?;

        sqlx::query(
            "UPDATE tasks
             SET status = ?2, assigned_agent_id = ?3, updated_at = ?4
             WHERE id = ?1",
        )
        .bind(&task.id)
        .bind(next_task_status)
        .bind(agent_id)
        .bind(&now)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

        sqlx::query(
            "INSERT INTO task_attempts (
                id, task_id, agent_id, phase, revision_number, attempt_number,
                provider, model_name, routing_reason, status, turn_count,
                started_at, heartbeat_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'dispatched', 0, ?10, ?10)",
        )
        .bind(&attempt_id)
        .bind(&task.id)
        .bind(agent_id)
        .bind(phase)
        .bind(task.current_revision)
        .bind(attempt_number)
        .bind(&route.provider)
        .bind(&route.model_name)
        .bind(&route.reason)
        .bind(&now)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

        let op_summary = format!(
            "Executing {} phase (rev {}/{}) via {}:{}",
            phase, task.current_revision, task.max_revisions, route.provider, route.model_name
        );
        AgentService::set_agent_active_in_tx(
            &mut tx,
            agent_id,
            &task.id,
            &attempt_id,
            &route.provider,
            &route.model_name,
            &op_summary,
        )
        .await
        .map_err(|e| e.to_string())?;

        let evt_state = EventHub::record_in_tx(
            &mut tx,
            NewEvent {
                event_id: None,
                timestamp: Some(now.clone()),
                event_type: "task.state_changed".to_string(),
                category: "task".to_string(),
                source: "control_plane.orchestrator".to_string(),
                correlation_id: task.correlation_id.clone(),
                task_id: Some(task.id.clone()),
                attempt_id: Some(attempt_id.clone()),
                agent_id: Some(agent_id.to_string()),
                severity: "info".to_string(),
                summary: format!(
                    "Task transitioned to '{}' (rev {}, branch {})",
                    next_task_status, task.current_revision, branch_name
                ),
                payload: serde_json::json!({
                    "status": next_task_status,
                    "phase": phase,
                    "revision": task.current_revision,
                    "worktree": worktree_path,
                    "branch": branch_name,
                }),
            },
        )
        .await
        .map_err(|e| e.to_string())?;

        let evt_route = EventHub::record_in_tx(
            &mut tx,
            NewEvent {
                event_id: None,
                timestamp: Some(now.clone()),
                event_type: "model.routed".to_string(),
                category: "model".to_string(),
                source: "control_plane.router".to_string(),
                correlation_id: task.correlation_id.clone(),
                task_id: Some(task.id.clone()),
                attempt_id: Some(attempt_id.clone()),
                agent_id: Some(agent_id.to_string()),
                severity: "info".to_string(),
                summary: format!(
                    "Routed {} to {}:{} ({})",
                    role, route.provider, route.model_name, route.reason
                ),
                payload: serde_json::json!({
                    "provider": route.provider,
                    "model_name": route.model_name,
                    "fallback_provider": route.fallback_provider,
                    "fallback_model_name": route.fallback_model_name,
                    "reason": route.reason,
                }),
            },
        )
        .await
        .map_err(|e| e.to_string())?;

        let evt_agent = EventHub::record_in_tx(
            &mut tx,
            NewEvent {
                event_id: None,
                timestamp: Some(now),
                event_type: "agent.activated".to_string(),
                category: "agent".to_string(),
                source: "control_plane.orchestrator".to_string(),
                correlation_id: task.correlation_id.clone(),
                task_id: Some(task.id.clone()),
                attempt_id: Some(attempt_id.clone()),
                agent_id: Some(agent_id.to_string()),
                severity: "info".to_string(),
                summary: op_summary,
                payload: serde_json::json!({
                    "role": role,
                    "phase": phase,
                    "attempt_number": attempt_number,
                }),
            },
        )
        .await
        .map_err(|e| e.to_string())?;

        tx.commit().await.map_err(|e| e.to_string())?;
        self.events.broadcast_committed(evt_state);
        self.events.broadcast_committed(evt_route);
        self.events.broadcast_committed(evt_agent);

        // Dispatch execution asynchronously to Python Agent Runtime
        let dispatch_payload = serde_json::json!({
            "attempt_id": attempt_id,
            "task_id": task.id,
            "correlation_id": task.correlation_id,
            "agent_id": agent_id,
            "role": role,
            "domain": domain,
            "engine_class": engine_class,
            "execution_mode": execution_mode,
            "task_mode": task.task_mode,
            "complexity_hint": task.complexity_hint,
            "file_scope_globs": file_scope_globs,
            "system_directive": system_directive,
            "phase": phase,
            "revision_number": task.current_revision,
            "privacy_level": task.privacy_level,
            "provider": route.provider,
            "model_name": route.model_name,
            "fallback_provider": route.fallback_provider,
            "fallback_model_name": route.fallback_model_name,
            "workspace_root": worktree_path,
            "allowed_tools": allowed_tools,
            "max_turns": task.max_turns_per_attempt,
            "timeout_seconds": task.timeout_seconds,
            "budget_usd": remaining_budget,
            "task_title": task.title,
            "task_description": task.description,
            "acceptance_criteria": task.acceptance_criteria,
            "prior_findings": prior_findings,
            "authoritative_git_diff": authoritative_diff,
            "builder_report_for_review": builder_report_for_review,
            "memory_context": memory_context,
        });

        let exec_url = format!("{}/internal/v1/executions", self.config.agent_runtime_url);
        match self
            .http
            .post(&exec_url)
            .header("X-Internal-Token", &self.config.internal_token)
            .json(&dispatch_payload)
            .send()
            .await
        {
            Ok(resp) if resp.status().is_success() => {
                let now_run = Utc::now().to_rfc3339();
                let _ = sqlx::query(
                    "UPDATE task_attempts SET status = 'running', heartbeat_at = ?2 WHERE id = ?1 AND status = 'dispatched'",
                )
                .bind(&attempt_id)
                .bind(&now_run)
                .execute(&self.pool)
                .await;
                info!(task_id = %task.id, attempt_id = %attempt_id, role = %role, "Dispatched attempt to Python runtime");
            }
            Ok(resp) => {
                let code = resp.status();
                let body = resp.text().await.unwrap_or_default();
                self.handle_attempt_completion(
                    &attempt_id,
                    AttemptCompletionPayload {
                        status: "failed".to_string(),
                        turn_count: 0,
                        decision_summary: "Failed dispatching execution to Python runtime"
                            .to_string(),
                        builder_report: None,
                        reviewer_report: None,
                        error_code: Some("RUNTIME_DISPATCH_REJECTED".to_string()),
                        error_message: Some(format!("Runtime HTTP {code}: {body}")),
                    },
                )
                .await?;
            }
            Err(e) => {
                self.handle_attempt_completion(
                    &attempt_id,
                    AttemptCompletionPayload {
                        status: "failed".to_string(),
                        turn_count: 0,
                        decision_summary: "Failed reaching Python runtime".to_string(),
                        builder_report: None,
                        reviewer_report: None,
                        error_code: Some("RUNTIME_UNREACHABLE".to_string()),
                        error_message: Some(e.to_string()),
                    },
                )
                .await?;
            }
        }

        Ok(())
    }

    pub async fn ingest_runtime_telemetry(
        &self,
        items: Vec<RuntimeTelemetryItem>,
    ) -> Result<usize, String> {
        let providers = self
            .models
            .list_provider_configs()
            .await
            .map_err(|e| e.to_string())?;
        let mut committed = Vec::new();
        let now = Utc::now().to_rfc3339();
        let mut tx = self.pool.begin().await.map_err(|e| e.to_string())?;

        for item in items {
            if let Some(ref att_id) = item.attempt_id {
                let _ = sqlx::query("UPDATE task_attempts SET heartbeat_at = ?2 WHERE id = ?1")
                    .bind(att_id)
                    .bind(&now)
                    .execute(&mut *tx)
                    .await;
            }
            if let (Some(ref agent_id), Some(ref att_id)) = (&item.agent_id, &item.attempt_id) {
                if item.event_type == "agent.operation_updated" {
                    let _ = sqlx::query(
                        "UPDATE agents SET current_operation = ?2, updated_at = ?3
                         WHERE id = ?1 AND current_attempt_id = ?4",
                    )
                    .bind(agent_id)
                    .bind(&item.summary)
                    .bind(&now)
                    .bind(att_id)
                    .execute(&mut *tx)
                    .await;
                }
            }

            if let Some(mr) = item.model_request {
                let mr_id = mr.id.unwrap_or_else(|| format!("mrq_{}", Uuid::new_v4()));
                let (est_cost, is_est) = ModelService::estimate_cost_usd(
                    &providers,
                    &mr.provider,
                    &mr.model_name,
                    mr.prompt_tokens,
                    mr.completion_tokens,
                );
                sqlx::query(
                    "INSERT OR IGNORE INTO model_requests (
                        id, task_id, attempt_id, agent_id, turn_number, provider, model_name,
                        status, latency_ms, prompt_tokens, completion_tokens, thinking_tokens,
                        total_tokens, estimated_cost_usd, is_cost_estimate, error_code,
                        error_message, created_at
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)",
                )
                .bind(&mr_id)
                .bind(&item.task_id)
                .bind(&item.attempt_id)
                .bind(&item.agent_id)
                .bind(mr.turn_number)
                .bind(&mr.provider)
                .bind(&mr.model_name)
                .bind(&mr.status)
                .bind(mr.latency_ms)
                .bind(mr.prompt_tokens)
                .bind(mr.completion_tokens)
                .bind(mr.thinking_tokens)
                .bind(mr.total_tokens)
                .bind(est_cost)
                .bind(if is_est { 1_i64 } else { 0_i64 })
                .bind(&mr.error_code)
                .bind(&mr.error_message)
                .bind(item.timestamp.as_deref().unwrap_or(&now))
                .execute(&mut *tx)
                .await
                .map_err(|e| e.to_string())?;

                if let (Some(cost), Some(ref tid)) = (est_cost, &item.task_id) {
                    if cost > 0.0 {
                        let _ = sqlx::query(
                            "UPDATE tasks SET spent_est_usd = spent_est_usd + ?2 WHERE id = ?1",
                        )
                        .bind(tid)
                        .bind(cost)
                        .execute(&mut *tx)
                        .await;
                    }
                }
            }

            if let Some(te) = item.tool_execution {
                if let (Some(ref tid), Some(ref aid), Some(ref agid)) =
                    (&item.task_id, &item.attempt_id, &item.agent_id)
                {
                    let te_id = te.id.unwrap_or_else(|| format!("tlx_{}", Uuid::new_v4()));
                    let args_str = serde_json::to_string(&te.arguments_redacted)
                        .unwrap_or_else(|_| "{}".into());
                    sqlx::query(
                        "INSERT OR IGNORE INTO tool_executions (
                            id, task_id, attempt_id, agent_id, turn_number, tool_name,
                            arguments_redacted_json, status, exit_code, duration_ms,
                            output_preview, approval_id, created_at
                         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
                    )
                    .bind(&te_id)
                    .bind(tid)
                    .bind(aid)
                    .bind(agid)
                    .bind(te.turn_number)
                    .bind(&te.tool_name)
                    .bind(&args_str)
                    .bind(&te.status)
                    .bind(te.exit_code)
                    .bind(te.duration_ms)
                    .bind(&te.output_preview)
                    .bind(&te.approval_id)
                    .bind(item.timestamp.as_deref().unwrap_or(&now))
                    .execute(&mut *tx)
                    .await
                    .map_err(|e| e.to_string())?;
                }
            }

            let evt = EventHub::record_in_tx(
                &mut tx,
                NewEvent {
                    event_id: item.event_id,
                    timestamp: item.timestamp,
                    event_type: item.event_type,
                    category: item.category,
                    source: item.source,
                    correlation_id: item.correlation_id,
                    task_id: item.task_id,
                    attempt_id: item.attempt_id,
                    agent_id: item.agent_id,
                    severity: item.severity,
                    summary: item.summary,
                    payload: item.payload,
                },
            )
            .await
            .map_err(|e| e.to_string())?;
            committed.push(evt);
        }

        tx.commit().await.map_err(|e| e.to_string())?;
        let count = committed.len();
        for evt in committed {
            self.events.broadcast_committed(evt);
        }
        Ok(count)
    }

    pub async fn handle_attempt_completion(
        &self,
        attempt_id: &str,
        payload: AttemptCompletionPayload,
    ) -> Result<(), String> {
        let att_row = sqlx::query("SELECT * FROM task_attempts WHERE id = ?1")
            .bind(attempt_id)
            .fetch_optional(&self.pool)
            .await
            .map_err(|e| e.to_string())?;

        let Some(att) = att_row else {
            return Err("Attempt not found".to_string());
        };
        let current_att_status: String = att.get("status");
        if matches!(
            current_att_status.as_str(),
            "succeeded" | "failed" | "cancelled" | "timed_out"
        ) {
            // Idempotent ignore if already finalized
            return Ok(());
        }

        let task_id: String = att.get("task_id");
        let agent_id: String = att.get("agent_id");
        let phase: String = att.get("phase");
        let revision_number: i64 = att.get("revision_number");

        let Some(task) = self
            .tasks
            .get_task(&task_id)
            .await
            .map_err(|e| e.to_string())?
        else {
            return Err("Task not found for attempt".to_string());
        };

        let report_val = if phase == "build" {
            payload.builder_report.clone()
        } else {
            payload.reviewer_report.clone()
        };
        let report_json = report_val
            .as_ref()
            .and_then(|v| serde_json::to_string(v).ok());

        let now = Utc::now().to_rfc3339();
        {
            let mut tx = self.pool.begin().await.map_err(|e| e.to_string())?;
            sqlx::query(
                "UPDATE task_attempts
                 SET status = ?2,
                     turn_count = ?3,
                     decision_summary = ?4,
                     report_json = ?5,
                     error_code = ?6,
                     error_message = ?7,
                     ended_at = ?8
                 WHERE id = ?1",
            )
            .bind(attempt_id)
            .bind(&payload.status)
            .bind(payload.turn_count)
            .bind(&payload.decision_summary)
            .bind(&report_json)
            .bind(&payload.error_code)
            .bind(&payload.error_message)
            .bind(&now)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;

            AgentService::set_agent_idle_in_tx(&mut tx, &agent_id)
                .await
                .map_err(|e| e.to_string())?;

            let evt = EventHub::record_in_tx(
                &mut tx,
                NewEvent {
                    event_id: None,
                    timestamp: Some(now.clone()),
                    event_type: "agent.idle".to_string(),
                    category: "agent".to_string(),
                    source: "control_plane.orchestrator".to_string(),
                    correlation_id: task.correlation_id.clone(),
                    task_id: Some(task_id.clone()),
                    attempt_id: Some(attempt_id.to_string()),
                    agent_id: Some(agent_id.clone()),
                    severity: if payload.status == "succeeded" {
                        "info".to_string()
                    } else {
                        "error".to_string()
                    },
                    summary: format!(
                        "{} finished {} phase (rev {}) with status '{}': {}",
                        agent_id, phase, revision_number, payload.status, payload.decision_summary
                    ),
                    payload: serde_json::json!({
                        "status": payload.status,
                        "turn_count": payload.turn_count,
                        "error_code": payload.error_code,
                    }),
                },
            )
            .await
            .map_err(|e| e.to_string())?;

            tx.commit().await.map_err(|e| e.to_string())?;
            self.events.broadcast_committed(evt);
        }

        // If task was already cancelled/paused externally, stop advancing
        if matches!(task.status.as_str(), "cancelled" | "failed" | "completed") {
            return Ok(());
        }

        if payload.status != "succeeded" {
            let code = payload
                .error_code
                .unwrap_or_else(|| "ATTEMPT_EXECUTION_FAILED".to_string());
            let msg = payload
                .error_message
                .unwrap_or_else(|| payload.decision_summary.clone());
            self.fail_task(&task, &code, &msg).await?;
            return Ok(());
        }

        if phase == "build" {
            self.advance_after_build(&task, attempt_id, revision_number, report_val)
                .await?;
        } else {
            self.advance_after_review(&task, attempt_id, revision_number, report_val)
                .await?;
        }

        self.notify_work();
        Ok(())
    }

    async fn advance_after_build(
        &self,
        task: &TaskSummary,
        attempt_id: &str,
        revision_number: i64,
        builder_report: Option<Value>,
    ) -> Result<(), String> {
        let report = builder_report.unwrap_or_else(|| {
            serde_json::json!({
                "summary": "Builder execution finished without structured report",
                "files_changed": [],
                "tests_executed": [],
                "criteria_coverage": [],
                "self_assessment": "incomplete"
            })
        });

        // Cross-check Builder's test claims against actual recorded tool_executions!
        let recorded_test_runs: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM tool_executions
             WHERE attempt_id = ?1 AND tool_name = 'run_tests'",
        )
        .bind(attempt_id)
        .fetch_one(&self.pool)
        .await
        .map_err(|e| e.to_string())?;

        let claimed_tests = report
            .get("tests_executed")
            .and_then(|v| v.as_array())
            .map(|a| a.len())
            .unwrap_or(0);

        let mut verified_report = report.clone();
        if claimed_tests > 0 && recorded_test_runs == 0 {
            if let Some(obj) = verified_report.as_object_mut() {
                obj.insert(
                    "control_plane_integrity_warning".to_string(),
                    serde_json::json!(
                        "Builder claimed test execution, but zero 'run_tests' tool executions were recorded for this attempt."
                    ),
                );
            }
        }

        // Capture candidate lessons as unapproved memories (approved = false)
        if let Some(lessons) = verified_report
            .get("candidate_lessons")
            .and_then(|v| v.as_array())
        {
            for lesson in lessons.iter().take(2) {
                if let (Some(title), Some(content)) = (
                    lesson.get("title").and_then(|v| v.as_str()),
                    lesson.get("content").and_then(|v| v.as_str()),
                ) {
                    let _ = self
                        .memory
                        .create_entry(MemoryCreateInput {
                            scope: "project_shared".to_string(),
                            owner_agent_id: None,
                            category: "approved_lesson".to_string(),
                            title: title.to_string(),
                            content: content.to_string(),
                            tags: vec!["candidate".to_string(), "builder".to_string()],
                            source_task_id: Some(task.id.clone()),
                            approved: Some(false),
                        })
                        .await;
                }
            }
        }

        // Store primary specialist / Builder report artifact
        let rep_bytes = serde_json::to_vec_pretty(&verified_report).unwrap_or_default();
        let _ = self
            .tasks
            .store_artifact(
                &task.id,
                &task.correlation_id,
                Some(attempt_id),
                Some(&task.builder_agent_id),
                "builder_report",
                &format!("builder-report-rev{revision_number}.json"),
                None,
                "application/json",
                &rep_bytes,
                serde_json::json!({ "revision": revision_number }),
            )
            .await;

        // If specialist emitted a structured Markdown deliverable, persist it as a SHA-256 artifact
        if let Some(deliverable_md) = verified_report
            .get("deliverable_markdown")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
        {
            let art_name = verified_report
                .get("deliverable_name")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .map(|s| format!("rev{revision_number}-{s}"))
                .unwrap_or_else(|| format!("deliverable-rev{revision_number}.md"));
            let _ = self
                .tasks
                .store_artifact(
                    &task.id,
                    &task.correlation_id,
                    Some(attempt_id),
                    Some(&task.builder_agent_id),
                    "file_snapshot",
                    &art_name,
                    None,
                    "text/markdown",
                    deliverable_md.as_bytes(),
                    serde_json::json!({
                        "revision": revision_number,
                        "is_deliverable": true,
                        "task_mode": task.task_mode,
                    }),
                )
                .await;
        }

        // Compute & store authoritative Git diff + changed file snapshots from isolated worktree
        if let (Some(ref wt), Some(ref base_sha)) =
            (&task.isolated_worktree_path, &task.base_commit_sha)
        {
            if let Ok(diff_text) = TaskService::compute_authoritative_git_diff(wt, base_sha) {
                if !diff_text.trim().is_empty() {
                    let _ = self
                        .tasks
                        .store_artifact(
                            &task.id,
                            &task.correlation_id,
                            Some(attempt_id),
                            Some(&task.builder_agent_id),
                            "git_diff",
                            &format!("changes-rev{revision_number}.diff"),
                            None,
                            "text/x-diff",
                            diff_text.as_bytes(),
                            serde_json::json!({
                                "revision": revision_number,
                                "line_count": diff_text.lines().count()
                            }),
                        )
                        .await;
                }
            }

            // Persist individual file snapshots for created/modified workspace files
            if let Some(files) = verified_report
                .get("files_changed")
                .and_then(|v| v.as_array())
            {
                let wt_root = std::path::Path::new(wt);
                if let Ok(canon_wt) = wt_root.canonicalize() {
                    for item in files.iter().take(15) {
                        let rel = item.get("path").and_then(|v| v.as_str()).unwrap_or("");
                        let ctype = item
                            .get("change_type")
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        if rel.is_empty() || ctype == "deleted" || rel.contains("..") {
                            continue;
                        }
                        let candidate = wt_root.join(rel);
                        if let Ok(canon_file) = candidate.canonicalize() {
                            if canon_file.starts_with(&canon_wt) && canon_file.is_file() {
                                if let Ok(bytes) = std::fs::read(&canon_file) {
                                    if bytes.len() <= 256 * 1024 {
                                        let snap_name = format!(
                                            "snapshot-rev{}-{}",
                                            revision_number,
                                            rel.replace(['/', '\\'], "_")
                                        );
                                        let _ = self
                                            .tasks
                                            .store_artifact(
                                                &task.id,
                                                &task.correlation_id,
                                                Some(attempt_id),
                                                Some(&task.builder_agent_id),
                                                "file_snapshot",
                                                &snap_name,
                                                Some(rel),
                                                "text/plain",
                                                &bytes,
                                                serde_json::json!({
                                                    "revision": revision_number,
                                                    "relative_path": rel,
                                                    "change_type": ctype,
                                                }),
                                            )
                                            .await;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        // Persist aggregated test execution output artifact if run_tests executed
        let test_rows = sqlx::query(
            "SELECT turn_number, status, exit_code, duration_ms, output_preview
             FROM tool_executions
             WHERE attempt_id = ?1 AND tool_name = 'run_tests'
             ORDER BY turn_number ASC",
        )
        .bind(attempt_id)
        .fetch_all(&self.pool)
        .await
        .unwrap_or_default();

        if !test_rows.is_empty() {
            let mut log_buf = String::new();
            for tr in &test_rows {
                let turn: i64 = tr.get("turn_number");
                let st: String = tr.get("status");
                let code: Option<i64> = tr.get("exit_code");
                let dur: i64 = tr.get("duration_ms");
                let out: Option<String> = tr.get("output_preview");
                log_buf.push_str(&format!(
                    "=== Turn {turn} | status={st} | exit_code={code:?} | duration={dur}ms ===\n{}\n\n",
                    out.unwrap_or_default()
                ));
            }
            let _ = self
                .tasks
                .store_artifact(
                    &task.id,
                    &task.correlation_id,
                    Some(attempt_id),
                    Some(&task.builder_agent_id),
                    "test_report",
                    &format!("test-results-rev{revision_number}.log"),
                    None,
                    "text/plain",
                    log_buf.as_bytes(),
                    serde_json::json!({
                        "revision": revision_number,
                        "runs": test_rows.len(),
                    }),
                )
                .await;
        }

        // Record structured inter-agent message (Builder -> Reviewer) and transition to 'reviewing'
        let summary = verified_report
            .get("summary")
            .and_then(|v| v.as_str())
            .unwrap_or("Builder completed implementation attempt")
            .to_string();
        let msg_type = if revision_number == 0 {
            "build_submission"
        } else {
            "revision_response"
        };
        let msg_id = format!("msg_{}", Uuid::new_v4());
        let now = Utc::now().to_rfc3339();
        let content_str =
            serde_json::to_string(&verified_report).unwrap_or_else(|_| "{}".to_string());

        let mut tx = self.pool.begin().await.map_err(|e| e.to_string())?;
        sqlx::query(
            "INSERT INTO agent_messages (
                id, task_id, attempt_id, revision_number, from_agent_id, to_agent_id,
                message_type, summary, structured_content_json, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        )
        .bind(&msg_id)
        .bind(&task.id)
        .bind(attempt_id)
        .bind(revision_number)
        .bind(&task.builder_agent_id)
        .bind(&task.reviewer_agent_id)
        .bind(msg_type)
        .bind(&summary)
        .bind(&content_str)
        .bind(&now)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

        sqlx::query(
            "UPDATE tasks
             SET status = CASE WHEN status = 'paused' THEN 'paused' ELSE 'reviewing' END,
                 paused_previous_status = CASE WHEN status = 'paused' THEN 'reviewing' ELSE paused_previous_status END,
                 updated_at = ?2
             WHERE id = ?1",
        )
        .bind(&task.id)
        .bind(&now)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

        let evt = EventHub::record_in_tx(
            &mut tx,
            NewEvent {
                event_id: None,
                timestamp: Some(now),
                event_type: "agent.message_sent".to_string(),
                category: "message".to_string(),
                source: "control_plane.orchestrator".to_string(),
                correlation_id: task.correlation_id.clone(),
                task_id: Some(task.id.clone()),
                attempt_id: Some(attempt_id.to_string()),
                agent_id: Some(task.builder_agent_id.clone()),
                severity: "info".to_string(),
                summary: format!(
                    "{} -> {} (rev {}): {}",
                    task.builder_agent_id.to_uppercase(),
                    task.reviewer_agent_id.to_uppercase(),
                    revision_number,
                    truncate_str(&summary, 180)
                ),
                payload: serde_json::json!({
                    "message_id": msg_id,
                    "from": task.builder_agent_id,
                    "to": task.reviewer_agent_id,
                    "message_type": msg_type,
                    "revision": revision_number,
                }),
            },
        )
        .await
        .map_err(|e| e.to_string())?;

        tx.commit().await.map_err(|e| e.to_string())?;
        self.events.broadcast_committed(evt);
        Ok(())
    }

    async fn advance_after_review(
        &self,
        task: &TaskSummary,
        attempt_id: &str,
        revision_number: i64,
        reviewer_report: Option<Value>,
    ) -> Result<(), String> {
        let mut report = reviewer_report.unwrap_or_else(|| {
            serde_json::json!({
                "verdict": "blocked",
                "summary": "Reviewer finished without returning a structured evaluation report",
                "findings": [],
                "criteria_verification": []
            })
        });

        let rep_bytes = serde_json::to_vec_pretty(&report).unwrap_or_default();
        let _ = self
            .tasks
            .store_artifact(
                &task.id,
                &task.correlation_id,
                Some(attempt_id),
                Some(&task.reviewer_agent_id),
                "reviewer_report",
                &format!("reviewer-report-rev{revision_number}.json"),
                None,
                "application/json",
                &rep_bytes,
                serde_json::json!({ "revision": revision_number }),
            )
            .await;

        // Deterministic Control Plane gate enforcement:
        // Count Critical & Major defects and check acceptance criteria verification
        let findings = report
            .get("findings")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        let blocking_defect_count = findings
            .iter()
            .filter(|f| {
                matches!(
                    f.get("severity").and_then(|s| s.as_str()),
                    Some("critical" | "major")
                )
            })
            .count();

        let criteria_verif = report
            .get("criteria_verification")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        let all_criteria_verified = !criteria_verif.is_empty()
            && criteria_verif.len() >= task.acceptance_criteria.len()
            && criteria_verif
                .iter()
                .all(|c| c.get("verified").and_then(|v| v.as_bool()) == Some(true));

        let raw_verdict = report
            .get("verdict")
            .and_then(|v| v.as_str())
            .unwrap_or("changes_requested")
            .to_string();

        let effective_verdict = if blocking_defect_count > 0 || !all_criteria_verified {
            if raw_verdict == "pass" {
                if let Some(obj) = report.as_object_mut() {
                    obj.insert(
                        "verdict".to_string(),
                        serde_json::json!("changes_requested"),
                    );
                    obj.insert(
                        "control_plane_verdict_override".to_string(),
                        serde_json::json!(
                            "Overrode 'pass' to 'changes_requested' due to open critical/major findings or unverified acceptance criteria."
                        ),
                    );
                }
            }
            "changes_requested"
        } else {
            raw_verdict.as_str()
        };

        let summary = report
            .get("summary")
            .and_then(|v| v.as_str())
            .unwrap_or("Reviewer evaluation completed")
            .to_string();
        let msg_id = format!("msg_{}", Uuid::new_v4());
        let now = Utc::now().to_rfc3339();
        let content_str = serde_json::to_string(&report).unwrap_or_else(|_| "{}".to_string());

        if effective_verdict == "pass" {
            // Check require_approval_for_merge setting
            let require_merge_approval = self.is_merge_approval_required().await;
            let diff_preview = match (&task.isolated_worktree_path, &task.base_commit_sha) {
                (Some(wt), Some(sha)) => {
                    TaskService::compute_authoritative_git_diff(wt, sha).unwrap_or_default()
                }
                _ => String::new(),
            };
            let has_changes = !diff_preview.trim().is_empty();

            {
                let mut tx = self.pool.begin().await.map_err(|e| e.to_string())?;
                sqlx::query(
                    "INSERT INTO agent_messages (
                        id, task_id, attempt_id, revision_number, from_agent_id, to_agent_id,
                        message_type, summary, structured_content_json, created_at
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'verification_verdict', ?7, ?8, ?9)",
                )
                .bind(&msg_id)
                .bind(&task.id)
                .bind(attempt_id)
                .bind(revision_number)
                .bind(&task.reviewer_agent_id)
                .bind(&task.builder_agent_id)
                .bind(&summary)
                .bind(&content_str)
                .bind(&now)
                .execute(&mut *tx)
                .await
                .map_err(|e| e.to_string())?;

                sqlx::query("UPDATE tasks SET final_summary = ?2, updated_at = ?3 WHERE id = ?1")
                    .bind(&task.id)
                    .bind(&summary)
                    .bind(&now)
                    .execute(&mut *tx)
                    .await
                    .map_err(|e| e.to_string())?;

                let evt_msg = EventHub::record_in_tx(
                    &mut tx,
                    NewEvent {
                        event_id: None,
                        timestamp: Some(now.clone()),
                        event_type: "agent.message_sent".to_string(),
                        category: "message".to_string(),
                        source: "control_plane.orchestrator".to_string(),
                        correlation_id: task.correlation_id.clone(),
                        task_id: Some(task.id.clone()),
                        attempt_id: Some(attempt_id.to_string()),
                        agent_id: Some(task.reviewer_agent_id.clone()),
                        severity: "info".to_string(),
                        summary: format!(
                            "{} verified PASS (rev {}): {}",
                            task.reviewer_agent_id.to_uppercase(),
                            revision_number,
                            truncate_str(&summary, 180)
                        ),
                        payload: serde_json::json!({
                            "verdict": "pass",
                            "revision": revision_number,
                            "findings_count": findings.len(),
                        }),
                    },
                )
                .await
                .map_err(|e| e.to_string())?;

                tx.commit().await.map_err(|e| e.to_string())?;
                self.events.broadcast_committed(evt_msg);
            }

            if require_merge_approval && has_changes {
                let _ = self
                    .approvals
                    .request_approval(CreateApprovalInput {
                        task_id: task.id.clone(),
                        attempt_id: None,
                        requesting_agent_id: task.builder_agent_id.clone(),
                        correlation_id: task.correlation_id.clone(),
                        action_type: "merge_worktree".to_string(),
                        risk_level: "medium".to_string(),
                        reason: format!(
                            "Apply verified isolated worktree changes from branch '{}' into target workspace '{}'",
                            task.git_branch_name.as_deref().unwrap_or("worktree"),
                            task.target_workspace_path
                        ),
                        proposed_changes: serde_json::json!({
                            "target_workspace_path": task.target_workspace_path,
                            "isolated_worktree_path": task.isolated_worktree_path,
                            "diff_preview": truncate_str(&diff_preview, 12000),
                            "reviewer_summary": summary,
                        }),
                        ttl_minutes: Some(1440),
                    })
                    .await?;
            } else {
                if has_changes {
                    let _ = self.tasks.apply_approved_worktree_changes(&task.id).await?;
                }
                let mut tx = self.pool.begin().await.map_err(|e| e.to_string())?;
                sqlx::query(
                    "UPDATE tasks SET status = 'completed', completed_at = ?2, updated_at = ?2 WHERE id = ?1",
                )
                .bind(&task.id)
                .bind(&now)
                .execute(&mut *tx)
                .await
                .map_err(|e| e.to_string())?;

                let evt_done = EventHub::record_in_tx(
                    &mut tx,
                    NewEvent {
                        event_id: None,
                        timestamp: Some(now),
                        event_type: "task.completed".to_string(),
                        category: "task".to_string(),
                        source: "control_plane.orchestrator".to_string(),
                        correlation_id: task.correlation_id.clone(),
                        task_id: Some(task.id.clone()),
                        attempt_id: Some(attempt_id.to_string()),
                        agent_id: None,
                        severity: "info".to_string(),
                        summary: format!(
                            "Task '{}' completed after {} revision(s)",
                            task.title, revision_number
                        ),
                        payload: serde_json::json!({ "revisions_used": revision_number }),
                    },
                )
                .await
                .map_err(|e| e.to_string())?;
                tx.commit().await.map_err(|e| e.to_string())?;
                self.events.broadcast_committed(evt_done);
            }
            return Ok(());
        }

        // Verdict is changes_requested or blocked: check bounded revision cap!
        if revision_number < task.max_revisions {
            let next_rev = revision_number + 1;
            let mut tx = self.pool.begin().await.map_err(|e| e.to_string())?;

            sqlx::query(
                "INSERT INTO agent_messages (
                    id, task_id, attempt_id, revision_number, from_agent_id, to_agent_id,
                    message_type, summary, structured_content_json, created_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'review_findings', ?7, ?8, ?9)",
            )
            .bind(&msg_id)
            .bind(&task.id)
            .bind(attempt_id)
            .bind(revision_number)
            .bind(&task.reviewer_agent_id)
            .bind(&task.builder_agent_id)
            .bind(&summary)
            .bind(&content_str)
            .bind(&now)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;

            sqlx::query(
                "UPDATE tasks
                 SET current_revision = ?2,
                     status = CASE WHEN status = 'paused' THEN 'paused' ELSE 'revision_requested' END,
                     paused_previous_status = CASE WHEN status = 'paused' THEN 'revision_requested' ELSE paused_previous_status END,
                     updated_at = ?3
                 WHERE id = ?1",
            )
            .bind(&task.id)
            .bind(next_rev)
            .bind(&now)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;

            let evt_msg = EventHub::record_in_tx(
                &mut tx,
                NewEvent {
                    event_id: None,
                    timestamp: Some(now.clone()),
                    event_type: "agent.message_sent".to_string(),
                    category: "message".to_string(),
                    source: "control_plane.orchestrator".to_string(),
                    correlation_id: task.correlation_id.clone(),
                    task_id: Some(task.id.clone()),
                    attempt_id: Some(attempt_id.to_string()),
                    agent_id: Some(task.reviewer_agent_id.clone()),
                    severity: "warn".to_string(),
                    summary: format!(
                        "{} -> {}: {} blocking finding(s); scheduling revision {}/{}",
                        task.reviewer_agent_id.to_uppercase(),
                        task.builder_agent_id.to_uppercase(),
                        blocking_defect_count,
                        next_rev,
                        task.max_revisions
                    ),
                    payload: serde_json::json!({
                        "blocking_defects": blocking_defect_count,
                        "total_findings": findings.len(),
                        "next_revision": next_rev,
                    }),
                },
            )
            .await
            .map_err(|e| e.to_string())?;

            let evt_rev = EventHub::record_in_tx(
                &mut tx,
                NewEvent {
                    event_id: None,
                    timestamp: Some(now),
                    event_type: "task.revision_scheduled".to_string(),
                    category: "task".to_string(),
                    source: "control_plane.orchestrator".to_string(),
                    correlation_id: task.correlation_id.clone(),
                    task_id: Some(task.id.clone()),
                    attempt_id: Some(attempt_id.to_string()),
                    agent_id: Some(task.builder_agent_id.clone()),
                    severity: "warn".to_string(),
                    summary: format!(
                        "Scheduled revision {}/{} for task '{}'",
                        next_rev, task.max_revisions, task.title
                    ),
                    payload: serde_json::json!({ "revision": next_rev }),
                },
            )
            .await
            .map_err(|e| e.to_string())?;

            tx.commit().await.map_err(|e| e.to_string())?;
            self.events.broadcast_committed(evt_msg);
            self.events.broadcast_committed(evt_rev);
        } else {
            self.fail_task(
                task,
                "MAX_REVISIONS_EXCEEDED",
                &format!(
                    "Reached maximum configured revision limit ({}) with {} unresolved critical/major finding(s): {}",
                    task.max_revisions, blocking_defect_count, summary
                ),
            )
            .await?;
        }

        Ok(())
    }

    async fn is_merge_approval_required(&self) -> bool {
        let raw: Option<String> = sqlx::query_scalar(
            "SELECT value_json FROM system_settings WHERE key = 'execution_limits'",
        )
        .fetch_optional(&self.pool)
        .await
        .ok()
        .flatten();

        raw.and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .and_then(|v| {
                v.get("require_approval_for_merge")
                    .and_then(|b| b.as_bool())
            })
            .unwrap_or(self.config.require_approval_for_merge)
    }

    pub async fn fail_task(
        &self,
        task: &TaskSummary,
        code: &str,
        message: &str,
    ) -> Result<(), String> {
        let now = Utc::now().to_rfc3339();
        let mut tx = self.pool.begin().await.map_err(|e| e.to_string())?;
        sqlx::query(
            "UPDATE tasks
             SET status = 'failed',
                 failure_code = ?2,
                 failure_message = ?3,
                 completed_at = ?4,
                 updated_at = ?4
             WHERE id = ?1",
        )
        .bind(&task.id)
        .bind(code)
        .bind(message)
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
        .bind(&task.id)
        .bind(&now)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

        let evt = EventHub::record_in_tx(
            &mut tx,
            NewEvent {
                event_id: None,
                timestamp: Some(now),
                event_type: if code.contains("PRIVACY") {
                    "security.policy_blocked".to_string()
                } else {
                    "task.failed".to_string()
                },
                category: if code.contains("PRIVACY") {
                    "system".to_string()
                } else {
                    "task".to_string()
                },
                source: "control_plane.orchestrator".to_string(),
                correlation_id: task.correlation_id.clone(),
                task_id: Some(task.id.clone()),
                attempt_id: None,
                agent_id: None,
                severity: "error".to_string(),
                summary: format!("Task '{}' failed [{}]: {}", task.title, code, message),
                payload: serde_json::json!({
                    "failure_code": code,
                    "failure_message": message,
                }),
            },
        )
        .await
        .map_err(|e| e.to_string())?;

        tx.commit().await.map_err(|e| e.to_string())?;
        self.events.broadcast_committed(evt);
        Ok(())
    }

    async fn tick_watchdog(&self) -> Result<(), String> {
        let now = Utc::now();
        let now_str = now.to_rfc3339();

        // 0. Purge expired TTL memory entries (unapproved candidates & expired working notes)
        let _ = sqlx::query(
            "DELETE FROM memory_entries WHERE expires_at IS NOT NULL AND expires_at < ?1",
        )
        .bind(&now_str)
        .execute(&self.pool)
        .await;

        // 1. Expire stale pending approvals
        let expired_rows = sqlx::query(
            "SELECT id, task_id, attempt_id, action_type FROM approvals
             WHERE status = 'pending' AND expires_at < ?1",
        )
        .bind(&now_str)
        .fetch_all(&self.pool)
        .await
        .map_err(|e| e.to_string())?;

        for row in expired_rows {
            let apr_id: String = row.get("id");
            let tid: String = row.get("task_id");
            let att_id: Option<String> = row.get("attempt_id");
            sqlx::query("UPDATE approvals SET status = 'expired', decided_at = ?2 WHERE id = ?1")
                .bind(&apr_id)
                .bind(&now_str)
                .execute(&self.pool)
                .await
                .map_err(|e| e.to_string())?;

            if let Some(ref aid) = att_id {
                self.notify_runtime_cancel(aid).await;
            }
            if let Ok(Some(t)) = self.tasks.get_task(&tid).await {
                let _ = self
                    .fail_task(
                        &t,
                        "APPROVAL_EXPIRED",
                        "Approval window expired without operator response",
                    )
                    .await;
            }
        }

        // 2. Timeout stalled active attempts (excluding attempts suspended in waiting_approval)
        let active_rows = sqlx::query(
            "SELECT ta.id, ta.task_id, ta.started_at, t.timeout_seconds
             FROM task_attempts ta
             JOIN tasks t ON t.id = ta.task_id
             WHERE ta.status IN ('dispatched', 'running')",
        )
        .fetch_all(&self.pool)
        .await
        .map_err(|e| e.to_string())?;

        for row in active_rows {
            let aid: String = row.get("id");
            let started_str: String = row.get("started_at");
            let timeout_secs: i64 = row.get("timeout_seconds");
            if let Ok(started) = chrono::DateTime::parse_from_rfc3339(&started_str) {
                let elapsed = (now - started.with_timezone(&Utc)).num_seconds();
                if elapsed > timeout_secs + 15 {
                    self.notify_runtime_cancel(&aid).await;
                    let _ = self
                        .handle_attempt_completion(
                            &aid,
                            AttemptCompletionPayload {
                                status: "failed".to_string(),
                                turn_count: 0,
                                decision_summary: "Attempt exceeded configured wall-clock timeout"
                                    .to_string(),
                                builder_report: None,
                                reviewer_report: None,
                                error_code: Some("ATTEMPT_TIMEOUT".to_string()),
                                error_message: Some(format!(
                                    "Attempt timed out after {elapsed}s (limit {timeout_secs}s)"
                                )),
                            },
                        )
                        .await;
                }
            }
        }

        Ok(())
    }
}

fn truncate_str(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        s.to_string()
    } else {
        let mut out: String = s.chars().take(max_chars).collect();
        out.push('…');
        out
    }
}
