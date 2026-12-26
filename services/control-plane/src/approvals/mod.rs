use chrono::{Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{Row, SqlitePool};
use uuid::Uuid;

use crate::events::{EventHub, NewEvent};
use crate::security::sha256_hex;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApprovalRecord {
    pub id: String,
    pub task_id: String,
    pub attempt_id: Option<String>,
    pub requesting_agent_id: String,
    pub action_type: String,
    pub risk_level: String,
    pub reason: String,
    pub proposed_changes: Value,
    pub action_sha256: String,
    pub status: String,
    pub decision_note: Option<String>,
    pub decided_at: Option<String>,
    pub expires_at: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateApprovalInput {
    pub task_id: String,
    pub attempt_id: Option<String>,
    pub requesting_agent_id: String,
    pub correlation_id: String,
    pub action_type: String,
    pub risk_level: String,
    pub reason: String,
    pub proposed_changes: Value,
    pub ttl_minutes: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ApprovalDecisionInput {
    pub decision: String,
    pub note: Option<String>,
}

#[derive(Clone)]
pub struct ApprovalService {
    pool: SqlitePool,
    events: EventHub,
}

impl ApprovalService {
    pub fn new(pool: SqlitePool, events: EventHub) -> Self {
        Self { pool, events }
    }

    pub async fn list_approvals(
        &self,
        status: Option<&str>,
    ) -> Result<Vec<ApprovalRecord>, sqlx::Error> {
        let rows = sqlx::query(
            "SELECT id, task_id, attempt_id, requesting_agent_id, action_type, risk_level,
                    reason, proposed_changes_json, action_sha256, status, decision_note,
                    decided_at, expires_at, created_at
             FROM approvals
             WHERE (?1 IS NULL OR status = ?1)
             ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, created_at DESC
             LIMIT 100",
        )
        .bind(status)
        .fetch_all(&self.pool)
        .await?;

        Ok(rows.iter().map(Self::map_row).collect())
    }

    pub async fn get_approval(&self, id: &str) -> Result<Option<ApprovalRecord>, sqlx::Error> {
        let row = sqlx::query(
            "SELECT id, task_id, attempt_id, requesting_agent_id, action_type, risk_level,
                    reason, proposed_changes_json, action_sha256, status, decision_note,
                    decided_at, expires_at, created_at
             FROM approvals WHERE id = ?1",
        )
        .bind(id)
        .fetch_optional(&self.pool)
        .await?;
        Ok(row.as_ref().map(Self::map_row))
    }

    pub async fn request_approval(
        &self,
        input: CreateApprovalInput,
    ) -> Result<ApprovalRecord, String> {
        let id = format!("apr_{}", Uuid::new_v4());
        let now = Utc::now();
        let ttl = input
            .ttl_minutes
            .unwrap_or(match input.action_type.as_str() {
                "merge_worktree" | "manual_override" => 1440,
                "execute_restricted_command" => 15,
                _ => 30,
            });
        let expires_at = (now + Duration::minutes(ttl)).to_rfc3339();
        let created_at = now.to_rfc3339();
        let changes_str =
            serde_json::to_string(&input.proposed_changes).unwrap_or_else(|_| "{}".into());
        let action_sha256 = sha256_hex(changes_str.as_bytes());

        let mut tx = self.pool.begin().await.map_err(|e| e.to_string())?;

        if input.action_type == "merge_worktree" {
            sqlx::query(
                "UPDATE approvals
                 SET status = 'cancelled',
                     decision_note = 'Superseded by newer merge_worktree approval request',
                     decided_at = ?2
                 WHERE task_id = ?1 AND action_type = 'merge_worktree' AND status = 'pending'",
            )
            .bind(&input.task_id)
            .bind(&created_at)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
        }

        sqlx::query(
            "INSERT INTO approvals (
                id, task_id, attempt_id, requesting_agent_id, action_type, risk_level,
                reason, proposed_changes_json, action_sha256, status, expires_at, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'pending', ?10, ?11)",
        )
        .bind(&id)
        .bind(&input.task_id)
        .bind(&input.attempt_id)
        .bind(&input.requesting_agent_id)
        .bind(&input.action_type)
        .bind(&input.risk_level)
        .bind(&input.reason)
        .bind(&changes_str)
        .bind(&action_sha256)
        .bind(&expires_at)
        .bind(&created_at)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

        // Transition task & agent to waiting approval state
        sqlx::query(
            "UPDATE tasks
             SET paused_previous_status = status,
                 status = 'awaiting_approval',
                 updated_at = ?2
             WHERE id = ?1 AND status NOT IN ('completed', 'failed', 'cancelled', 'awaiting_approval')",
        )
        .bind(&input.task_id)
        .bind(&created_at)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

        if let Some(ref att_id) = input.attempt_id {
            sqlx::query("UPDATE task_attempts SET status = 'waiting_approval' WHERE id = ?1")
                .bind(att_id)
                .execute(&mut *tx)
                .await
                .map_err(|e| e.to_string())?;

            sqlx::query(
                "UPDATE agents SET status = 'waiting_approval', current_operation = ?2, updated_at = ?3
                 WHERE id = ?1 AND current_attempt_id = ?4",
            )
            .bind(&input.requesting_agent_id)
            .bind(format!("Waiting for human approval: {}", input.action_type))
            .bind(&created_at)
            .bind(att_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
        }

        let evt = EventHub::record_in_tx(
            &mut tx,
            NewEvent {
                event_id: None,
                timestamp: Some(created_at.clone()),
                event_type: "approval.requested".to_string(),
                category: "approval".to_string(),
                source: "control_plane.approvals".to_string(),
                correlation_id: input.correlation_id,
                task_id: Some(input.task_id.clone()),
                attempt_id: input.attempt_id.clone(),
                agent_id: Some(input.requesting_agent_id.clone()),
                severity: "warn".to_string(),
                summary: format!(
                    "[{}] Approval requested by {}: {}",
                    input.risk_level.to_uppercase(),
                    input.requesting_agent_id,
                    input.reason
                ),
                payload: serde_json::json!({
                    "approval_id": id,
                    "action_type": input.action_type,
                    "risk_level": input.risk_level,
                    "action_sha256": action_sha256,
                }),
            },
        )
        .await
        .map_err(|e| e.to_string())?;

        tx.commit().await.map_err(|e| e.to_string())?;
        self.events.broadcast_committed(evt);

        Ok(ApprovalRecord {
            id,
            task_id: input.task_id,
            attempt_id: input.attempt_id,
            requesting_agent_id: input.requesting_agent_id,
            action_type: input.action_type,
            risk_level: input.risk_level,
            reason: input.reason,
            proposed_changes: input.proposed_changes,
            action_sha256,
            status: "pending".to_string(),
            decision_note: None,
            decided_at: None,
            expires_at,
            created_at,
        })
    }

    pub async fn decide_approval(
        &self,
        approval_id: &str,
        input: ApprovalDecisionInput,
    ) -> Result<ApprovalRecord, String> {
        if input.decision != "approved" && input.decision != "rejected" {
            return Err("decision must be 'approved' or 'rejected'".to_string());
        }
        let Some(existing) = self
            .get_approval(approval_id)
            .await
            .map_err(|e| e.to_string())?
        else {
            return Err("Approval not found".to_string());
        };
        if existing.status != "pending" {
            return Err(format!(
                "Approval {} is already in status '{}'",
                approval_id, existing.status
            ));
        }

        let now = Utc::now().to_rfc3339();
        if existing.expires_at < now {
            return Err("Approval request has expired".to_string());
        }

        let corr_id: String = sqlx::query_scalar("SELECT correlation_id FROM tasks WHERE id = ?1")
            .bind(&existing.task_id)
            .fetch_optional(&self.pool)
            .await
            .map_err(|e| e.to_string())?
            .unwrap_or_else(|| "cor_system".to_string());

        let mut tx = self.pool.begin().await.map_err(|e| e.to_string())?;
        sqlx::query(
            "UPDATE approvals
             SET status = ?2, decision_note = ?3, decided_at = ?4
             WHERE id = ?1",
        )
        .bind(approval_id)
        .bind(&input.decision)
        .bind(&input.note)
        .bind(&now)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

        // If this was a mid-attempt tool gate, restore task & attempt active status
        if let Some(ref att_id) = existing.attempt_id {
            if existing.action_type != "merge_worktree" {
                sqlx::query(
                    "UPDATE task_attempts SET status = 'running', heartbeat_at = ?2 WHERE id = ?1 AND status = 'waiting_approval'",
                )
                .bind(att_id)
                .bind(&now)
                .execute(&mut *tx)
                .await
                .map_err(|e| e.to_string())?;

                sqlx::query(
                    "UPDATE tasks
                     SET status = COALESCE(paused_previous_status, 'building'),
                         paused_previous_status = NULL,
                         updated_at = ?2
                     WHERE id = ?1 AND status = 'awaiting_approval'",
                )
                .bind(&existing.task_id)
                .bind(&now)
                .execute(&mut *tx)
                .await
                .map_err(|e| e.to_string())?;

                sqlx::query(
                    "UPDATE agents SET status = 'executing', updated_at = ?2 WHERE id = ?1 AND current_attempt_id = ?3",
                )
                .bind(&existing.requesting_agent_id)
                .bind(&now)
                .bind(att_id)
                .execute(&mut *tx)
                .await
                .map_err(|e| e.to_string())?;
            }
        }

        let evt = EventHub::record_in_tx(
            &mut tx,
            NewEvent {
                event_id: None,
                timestamp: Some(now.clone()),
                event_type: "approval.decided".to_string(),
                category: "approval".to_string(),
                source: "control_plane.operator".to_string(),
                correlation_id: corr_id,
                task_id: Some(existing.task_id.clone()),
                attempt_id: existing.attempt_id.clone(),
                agent_id: Some(existing.requesting_agent_id.clone()),
                severity: if input.decision == "approved" {
                    "info".to_string()
                } else {
                    "warn".to_string()
                },
                summary: format!(
                    "Operator {} action '{}' for task {}",
                    input.decision, existing.action_type, existing.task_id
                ),
                payload: serde_json::json!({
                    "approval_id": approval_id,
                    "decision": input.decision,
                    "note": input.note,
                    "action_type": existing.action_type,
                }),
            },
        )
        .await
        .map_err(|e| e.to_string())?;

        tx.commit().await.map_err(|e| e.to_string())?;
        self.events.broadcast_committed(evt);

        Ok(ApprovalRecord {
            status: input.decision,
            decision_note: input.note,
            decided_at: Some(now),
            ..existing
        })
    }

    fn map_row(r: &sqlx::sqlite::SqliteRow) -> ApprovalRecord {
        let changes_str: String = r.get("proposed_changes_json");
        ApprovalRecord {
            id: r.get("id"),
            task_id: r.get("task_id"),
            attempt_id: r.get("attempt_id"),
            requesting_agent_id: r.get("requesting_agent_id"),
            action_type: r.get("action_type"),
            risk_level: r.get("risk_level"),
            reason: r.get("reason"),
            proposed_changes: serde_json::from_str(&changes_str)
                .unwrap_or_else(|_| serde_json::json!({})),
            action_sha256: r.get("action_sha256"),
            status: r.get("status"),
            decision_note: r.get("decision_note"),
            decided_at: r.get("decided_at"),
            expires_at: r.get("expires_at"),
            created_at: r.get("created_at"),
        }
    }
}
