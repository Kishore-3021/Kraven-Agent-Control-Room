use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{Row, Sqlite, SqlitePool, Transaction};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentSummary {
    pub id: String,
    pub role: String,
    pub display_name: String,
    pub description: String,
    pub status: String,
    pub current_task_id: Option<String>,
    pub current_attempt_id: Option<String>,
    pub current_provider: Option<String>,
    pub current_model: Option<String>,
    pub current_operation: Option<String>,
    pub allowed_tools: Vec<String>,
    pub started_operation_at: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentMessageRecord {
    pub id: String,
    pub task_id: String,
    pub attempt_id: Option<String>,
    pub revision_number: i64,
    pub from_agent_id: String,
    pub to_agent_id: String,
    pub message_type: String,
    pub summary: String,
    pub structured_content: Value,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolExecutionRecord {
    pub id: String,
    pub task_id: String,
    pub attempt_id: String,
    pub agent_id: String,
    pub turn_number: i64,
    pub tool_name: String,
    pub arguments_redacted: Value,
    pub status: String,
    pub exit_code: Option<i64>,
    pub duration_ms: i64,
    pub output_preview: Option<String>,
    pub approval_id: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentAttemptHistoryItem {
    pub id: String,
    pub task_id: String,
    pub phase: String,
    pub revision_number: i64,
    pub attempt_number: i64,
    pub provider: String,
    pub model_name: String,
    pub status: String,
    pub turn_count: i64,
    pub decision_summary: Option<String>,
    pub error_code: Option<String>,
    pub error_message: Option<String>,
    pub started_at: String,
    pub ended_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RegisterAgentInput {
    pub id: String,
    pub role: String,
    pub display_name: String,
    pub description: String,
    pub allowed_tools: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentDetail {
    pub agent: AgentSummary,
    pub recent_messages: Vec<AgentMessageRecord>,
    pub recent_tools: Vec<ToolExecutionRecord>,
    pub execution_history: Vec<AgentAttemptHistoryItem>,
    pub recent_errors: Vec<Value>,
}

#[derive(Clone)]
pub struct AgentService {
    pool: SqlitePool,
}

impl AgentService {
    pub fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    pub async fn list_agents(&self) -> Result<Vec<AgentSummary>, sqlx::Error> {
        let rows = sqlx::query(
            "SELECT id, role, display_name, description, status, current_task_id,
                    current_attempt_id, current_provider, current_model, current_operation,
                    allowed_tools_json, started_operation_at, updated_at
             FROM agents
             ORDER BY CASE id WHEN 'builder' THEN 1 WHEN 'reviewer' THEN 2 ELSE 3 END, id ASC",
        )
        .fetch_all(&self.pool)
        .await?;

        Ok(rows.iter().map(Self::map_agent_row).collect())
    }

    pub async fn register_agent(&self, input: RegisterAgentInput) -> Result<AgentSummary, String> {
        let id = input.id.trim().to_lowercase();
        if id.len() < 3
            || id.len() > 32
            || !id
                .chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
        {
            return Err(
                "Agent id must be 3-32 chars of lowercase letters, digits, '-', or '_'".to_string(),
            );
        }

        let role = input.role.trim().to_uppercase();
        let valid_roles = [
            "BUILDER",
            "REVIEWER",
            "ARCHITECT",
            "SECURITY_AUDITOR",
            "QA_ENGINEER",
        ];
        if !valid_roles.contains(&role.as_str()) {
            return Err(format!(
                "Unsupported role '{role}'. Must be one of: {}",
                valid_roles.join(", ")
            ));
        }

        let display_name = input.display_name.trim().to_string();
        if display_name.len() < 3 || display_name.len() > 80 {
            return Err("display_name must be between 3 and 80 characters".to_string());
        }
        let description = input.description.trim().to_string();
        if description.len() < 10 {
            return Err("description must be at least 10 characters".to_string());
        }

        let all_known_tools = [
            "list_directory",
            "read_file",
            "search_workspace",
            "write_file",
            "apply_patch",
            "delete_file",
            "git_status",
            "git_diff",
            "run_tests",
            "run_restricted_cmd",
        ];
        let readonly_tools = [
            "list_directory",
            "read_file",
            "search_workspace",
            "git_status",
            "git_diff",
            "run_tests",
        ];
        let is_readonly_role = matches!(
            role.as_str(),
            "REVIEWER" | "ARCHITECT" | "SECURITY_AUDITOR" | "QA_ENGINEER"
        );

        let mut sanitized_tools = Vec::new();
        for tool in input.allowed_tools {
            let t = tool.trim();
            if !all_known_tools.contains(&t) {
                return Err(format!("Unknown tool capability '{t}'"));
            }
            if is_readonly_role && !readonly_tools.contains(&t) {
                return Err(format!(
                    "Role '{role}' is least-privilege read-only/verification and cannot hold mutation tool '{t}'"
                ));
            }
            if !sanitized_tools.contains(&t.to_string()) {
                sanitized_tools.push(t.to_string());
            }
        }
        if sanitized_tools.is_empty() {
            return Err("Agent must have at least one permitted tool".to_string());
        }

        if self
            .get_agent(&id)
            .await
            .map_err(|e| e.to_string())?
            .is_some()
        {
            return Err(format!("Agent '{id}' is already registered"));
        }

        let now = Utc::now().to_rfc3339();
        let tools_json = serde_json::to_string(&sanitized_tools).map_err(|e| e.to_string())?;
        sqlx::query(
            "INSERT INTO agents (
                id, role, display_name, description, status, allowed_tools_json, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, 'idle', ?5, ?6, ?6)",
        )
        .bind(&id)
        .bind(&role)
        .bind(&display_name)
        .bind(&description)
        .bind(&tools_json)
        .bind(&now)
        .execute(&self.pool)
        .await
        .map_err(|e| e.to_string())?;

        self.get_agent(&id)
            .await
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Registered agent not found".to_string())
    }

    pub async fn get_agent(&self, agent_id: &str) -> Result<Option<AgentSummary>, sqlx::Error> {
        let row = sqlx::query(
            "SELECT id, role, display_name, description, status, current_task_id,
                    current_attempt_id, current_provider, current_model, current_operation,
                    allowed_tools_json, started_operation_at, updated_at
             FROM agents WHERE id = ?1",
        )
        .bind(agent_id)
        .fetch_optional(&self.pool)
        .await?;

        Ok(row.as_ref().map(Self::map_agent_row))
    }

    pub async fn get_agent_detail(
        &self,
        agent_id: &str,
    ) -> Result<Option<AgentDetail>, sqlx::Error> {
        let Some(agent) = self.get_agent(agent_id).await? else {
            return Ok(None);
        };

        let msg_rows = sqlx::query(
            "SELECT id, task_id, attempt_id, revision_number, from_agent_id, to_agent_id,
                    message_type, summary, structured_content_json, created_at
             FROM agent_messages
             WHERE from_agent_id = ?1 OR to_agent_id = ?1
             ORDER BY created_at DESC
             LIMIT 25",
        )
        .bind(agent_id)
        .fetch_all(&self.pool)
        .await?;

        let recent_messages = msg_rows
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

        let tool_rows = sqlx::query(
            "SELECT id, task_id, attempt_id, agent_id, turn_number, tool_name,
                    arguments_redacted_json, status, exit_code, duration_ms, output_preview,
                    approval_id, created_at
             FROM tool_executions
             WHERE agent_id = ?1
             ORDER BY created_at DESC
             LIMIT 30",
        )
        .bind(agent_id)
        .fetch_all(&self.pool)
        .await?;

        let recent_tools = tool_rows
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

        let hist_rows = sqlx::query(
            "SELECT id, task_id, phase, revision_number, attempt_number, provider, model_name,
                    status, turn_count, decision_summary, error_code, error_message, started_at, ended_at
             FROM task_attempts
             WHERE agent_id = ?1
             ORDER BY started_at DESC
             LIMIT 25",
        )
        .bind(agent_id)
        .fetch_all(&self.pool)
        .await?;

        let execution_history: Vec<AgentAttemptHistoryItem> = hist_rows
            .iter()
            .map(|r| AgentAttemptHistoryItem {
                id: r.get("id"),
                task_id: r.get("task_id"),
                phase: r.get("phase"),
                revision_number: r.get("revision_number"),
                attempt_number: r.get("attempt_number"),
                provider: r.get("provider"),
                model_name: r.get("model_name"),
                status: r.get("status"),
                turn_count: r.get("turn_count"),
                decision_summary: r.get("decision_summary"),
                error_code: r.get("error_code"),
                error_message: r.get("error_message"),
                started_at: r.get("started_at"),
                ended_at: r.get("ended_at"),
            })
            .collect();

        let error_rows = sqlx::query(
            "SELECT event_id, timestamp, event_type, summary, task_id, payload_json
             FROM events
             WHERE agent_id = ?1 AND severity = 'error'
             ORDER BY seq DESC
             LIMIT 15",
        )
        .bind(agent_id)
        .fetch_all(&self.pool)
        .await?;

        let recent_errors = error_rows
            .iter()
            .map(|r| {
                serde_json::json!({
                    "event_id": r.get::<String, _>("event_id"),
                    "timestamp": r.get::<String, _>("timestamp"),
                    "event_type": r.get::<String, _>("event_type"),
                    "summary": r.get::<String, _>("summary"),
                    "task_id": r.get::<Option<String>, _>("task_id"),
                })
            })
            .collect();

        Ok(Some(AgentDetail {
            agent,
            recent_messages,
            recent_tools,
            execution_history,
            recent_errors,
        }))
    }

    pub async fn set_agent_active_in_tx(
        tx: &mut Transaction<'_, Sqlite>,
        agent_id: &str,
        task_id: &str,
        attempt_id: &str,
        provider: &str,
        model: &str,
        operation: &str,
    ) -> Result<(), sqlx::Error> {
        let now = Utc::now().to_rfc3339();
        sqlx::query(
            "UPDATE agents
             SET status = 'executing',
                 current_task_id = ?2,
                 current_attempt_id = ?3,
                 current_provider = ?4,
                 current_model = ?5,
                 current_operation = ?6,
                 started_operation_at = ?7,
                 updated_at = ?7
             WHERE id = ?1",
        )
        .bind(agent_id)
        .bind(task_id)
        .bind(attempt_id)
        .bind(provider)
        .bind(model)
        .bind(operation)
        .bind(&now)
        .execute(&mut **tx)
        .await?;
        Ok(())
    }

    pub async fn set_agent_idle_in_tx(
        tx: &mut Transaction<'_, Sqlite>,
        agent_id: &str,
    ) -> Result<(), sqlx::Error> {
        let now = Utc::now().to_rfc3339();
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
             WHERE id = ?1",
        )
        .bind(agent_id)
        .bind(&now)
        .execute(&mut **tx)
        .await?;
        Ok(())
    }

    fn map_agent_row(row: &sqlx::sqlite::SqliteRow) -> AgentSummary {
        let tools_str: String = row.get("allowed_tools_json");
        let allowed_tools: Vec<String> = serde_json::from_str(&tools_str).unwrap_or_default();
        AgentSummary {
            id: row.get("id"),
            role: row.get("role"),
            display_name: row.get("display_name"),
            description: row.get("description"),
            status: row.get("status"),
            current_task_id: row.get("current_task_id"),
            current_attempt_id: row.get("current_attempt_id"),
            current_provider: row.get("current_provider"),
            current_model: row.get("current_model"),
            current_operation: row.get("current_operation"),
            allowed_tools,
            started_operation_at: row.get("started_operation_at"),
            updated_at: row.get("updated_at"),
        }
    }
}
