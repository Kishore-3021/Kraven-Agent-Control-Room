use std::collections::HashSet;

use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{Row, Sqlite, SqlitePool, Transaction};

const SPECIALIST_CATALOGUE_JSON: &str =
    include_str!("../../../../packages/contracts/specialists/catalogue.json");

pub const VALID_DOMAINS: &[&str] = &[
    "software_engineering",
    "cybersecurity",
    "design",
    "qa",
    "research",
    "data_ai",
    "business",
    "infrastructure",
    "personal_assistance",
];

pub const VALID_ENGINE_CLASSES: &[&str] = &[
    "workspace_producer",
    "independent_auditor",
    "research_synthesis",
    "data_analytics",
    "advisory_planning",
];

pub const VALID_EXECUTION_MODES: &[&str] = &[
    "worktree_mutation",
    "readonly_audit",
    "deliverable_artifact",
];

pub const ALL_KNOWN_TOOLS: &[&str] = &[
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
    "scan_security_patterns",
    "inspect_dependencies",
    "audit_ui_accessibility",
    "validate_schema_contract",
    "profile_dataset",
    "fetch_public_doc",
    "emit_deliverable_artifact",
];

pub const MUTATION_TOOLS: &[&str] = &[
    "write_file",
    "apply_patch",
    "delete_file",
    "run_restricted_cmd",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CatalogueSpecialistTemplate {
    pub id: String,
    pub role: String,
    pub domain: String,
    pub engine_class: String,
    pub execution_mode: String,
    pub display_name: String,
    pub description: String,
    pub capabilities: Vec<String>,
    pub allowed_tools: Vec<String>,
    #[serde(default)]
    pub file_scope_globs: Vec<String>,
    #[serde(default = "default_internal_privacy")]
    pub default_privacy_level: String,
    #[serde(default)]
    pub flagship: bool,
    #[serde(default)]
    pub system_directive: String,
}

#[derive(Debug, Clone, Deserialize)]
struct CatalogueEnvelope {
    pub schema_version: String,
    pub specialists: Vec<CatalogueSpecialistTemplate>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CatalogueEntryStatus {
    #[serde(flatten)]
    pub template: CatalogueSpecialistTemplate,
    pub registered: bool,
    pub enabled: bool,
}

fn default_internal_privacy() -> String {
    "internal".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentSummary {
    pub id: String,
    pub role: String,
    pub domain: String,
    pub engine_class: String,
    pub execution_mode: String,
    pub display_name: String,
    pub description: String,
    pub status: String,
    pub enabled: bool,
    pub capabilities: Vec<String>,
    pub file_scope_globs: Vec<String>,
    pub system_directive: String,
    pub default_privacy_level: String,
    pub verified_pass_rate: Option<f64>,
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
    pub domain: Option<String>,
    pub engine_class: Option<String>,
    pub execution_mode: Option<String>,
    pub capabilities: Option<Vec<String>>,
    pub file_scope_globs: Option<Vec<String>>,
    pub system_directive: Option<String>,
    pub default_privacy_level: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateAgentInput {
    pub enabled: Option<bool>,
    pub system_directive: Option<String>,
    pub capabilities: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CapabilityMatchRequest {
    #[serde(default = "default_task_mode")]
    pub task_mode: String,
    #[serde(default)]
    pub required_capabilities: Vec<String>,
    #[serde(default = "default_internal_privacy")]
    pub privacy_level: String,
    #[serde(default)]
    pub text_hint: String,
}

fn default_task_mode() -> String {
    "workspace_mutation".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CapabilityMatchResult {
    pub primary_agent_id: String,
    pub primary_score: f64,
    pub verifier_agent_id: String,
    pub verifier_score: f64,
    pub inferred_capabilities: Vec<String>,
    pub summary: String,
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

    pub fn load_embedded_catalogue() -> Vec<CatalogueSpecialistTemplate> {
        let parsed: CatalogueEnvelope = serde_json::from_str(SPECIALIST_CATALOGUE_JSON)
            .expect("embedded packages/contracts/specialists/catalogue.json must be valid JSON");
        let _ = parsed.schema_version;
        parsed.specialists
    }

    pub async fn list_catalogue(&self) -> Result<Vec<CatalogueEntryStatus>, sqlx::Error> {
        let registered = self.list_agents().await?;
        let templates = Self::load_embedded_catalogue();
        Ok(templates
            .into_iter()
            .map(|tpl| {
                let found = registered.iter().find(|a| a.id == tpl.id);
                CatalogueEntryStatus {
                    template: tpl,
                    registered: found.is_some(),
                    enabled: found.map(|a| a.enabled).unwrap_or(false),
                }
            })
            .collect())
    }

    pub async fn activate_from_catalogue(&self, agent_id: &str) -> Result<AgentSummary, String> {
        let target_id = agent_id.trim().to_lowercase();
        let templates = Self::load_embedded_catalogue();
        let Some(tpl) = templates.into_iter().find(|t| t.id == target_id) else {
            return Err(format!(
                "Specialist '{target_id}' does not exist in the vetted specialist catalogue"
            ));
        };

        if let Some(existing) = self
            .get_agent(&target_id)
            .await
            .map_err(|e| e.to_string())?
        {
            if !existing.enabled {
                return self
                    .update_agent(
                        &target_id,
                        UpdateAgentInput {
                            enabled: Some(true),
                            system_directive: None,
                            capabilities: None,
                        },
                    )
                    .await;
            }
            return Ok(existing);
        }

        self.register_agent(RegisterAgentInput {
            id: tpl.id,
            role: tpl.role,
            display_name: tpl.display_name,
            description: tpl.description,
            allowed_tools: tpl.allowed_tools,
            domain: Some(tpl.domain),
            engine_class: Some(tpl.engine_class),
            execution_mode: Some(tpl.execution_mode),
            capabilities: Some(tpl.capabilities),
            file_scope_globs: Some(tpl.file_scope_globs),
            system_directive: Some(tpl.system_directive),
            default_privacy_level: Some(tpl.default_privacy_level),
        })
        .await
    }

    pub async fn activate_flagship_workforce(&self) -> Result<Vec<AgentSummary>, String> {
        let templates = Self::load_embedded_catalogue();
        let mut activated = Vec::new();
        for tpl in templates.into_iter().filter(|t| t.flagship) {
            let summary = self.activate_from_catalogue(&tpl.id).await?;
            activated.push(summary);
        }
        Ok(activated)
    }

    pub async fn update_agent(
        &self,
        agent_id: &str,
        update: UpdateAgentInput,
    ) -> Result<AgentSummary, String> {
        let Some(existing) = self.get_agent(agent_id).await.map_err(|e| e.to_string())? else {
            return Err(format!("Agent '{agent_id}' not found"));
        };

        if update.enabled == Some(false) && existing.status == "executing" {
            return Err(format!(
                "Cannot disable specialist '{agent_id}' while it is actively executing a task"
            ));
        }

        let next_enabled = update.enabled.unwrap_or(existing.enabled);
        let next_directive = update
            .system_directive
            .unwrap_or(existing.system_directive.clone());
        let next_caps = update.capabilities.unwrap_or(existing.capabilities.clone());
        let caps_json = serde_json::to_string(&next_caps).map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();

        sqlx::query(
            "UPDATE agents
             SET enabled = ?2,
                 system_directive = ?3,
                 capabilities_json = ?4,
                 updated_at = ?5
             WHERE id = ?1",
        )
        .bind(agent_id)
        .bind(if next_enabled { 1_i64 } else { 0_i64 })
        .bind(next_directive.trim())
        .bind(&caps_json)
        .bind(&now)
        .execute(&self.pool)
        .await
        .map_err(|e| e.to_string())?;

        self.get_agent(agent_id)
            .await
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Updated agent disappeared".to_string())
    }

    pub async fn list_agents(&self) -> Result<Vec<AgentSummary>, sqlx::Error> {
        let rows = sqlx::query(
            "SELECT a.id, a.role, a.domain, a.engine_class, a.execution_mode,
                    a.display_name, a.description, a.status, a.enabled,
                    a.capabilities_json, a.file_scope_globs_json, a.system_directive,
                    a.default_privacy_level, a.current_task_id, a.current_attempt_id,
                    a.current_provider, a.current_model, a.current_operation,
                    a.allowed_tools_json, a.started_operation_at, a.updated_at,
                    (SELECT AVG(er.pass_rate) FROM evaluation_runs er WHERE er.agent_id = a.id) AS verified_pass_rate
             FROM agents a
             ORDER BY CASE a.id WHEN 'builder' THEN 1 WHEN 'reviewer' THEN 2 ELSE 3 END,
                      a.domain ASC, a.id ASC",
        )
        .fetch_all(&self.pool)
        .await?;

        Ok(rows.iter().map(Self::map_agent_row).collect())
    }

    pub async fn register_agent(&self, input: RegisterAgentInput) -> Result<AgentSummary, String> {
        let id = input.id.trim().to_lowercase();
        if id.len() < 3
            || id.len() > 36
            || !id
                .chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
        {
            return Err(
                "Agent id must be 3-36 chars of lowercase letters, digits, '-', or '_'".to_string(),
            );
        }

        let role = input.role.trim().to_uppercase();
        if role.len() < 2
            || role.len() > 40
            || !role
                .chars()
                .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_')
        {
            return Err("Role must be 2-40 chars of uppercase letters, digits, or '_'".to_string());
        }

        let (inferred_domain, inferred_engine, inferred_mode) = infer_defaults_from_role(&role);
        let domain = input
            .domain
            .as_deref()
            .map(|s| s.trim().to_lowercase())
            .unwrap_or_else(|| inferred_domain.to_string());
        if !VALID_DOMAINS.contains(&domain.as_str()) {
            return Err(format!(
                "Unsupported domain '{domain}'. Must be one of: {}",
                VALID_DOMAINS.join(", ")
            ));
        }

        let engine_class = input
            .engine_class
            .as_deref()
            .map(|s| s.trim().to_lowercase())
            .unwrap_or_else(|| inferred_engine.to_string());
        if !VALID_ENGINE_CLASSES.contains(&engine_class.as_str()) {
            return Err(format!(
                "Unsupported engine_class '{engine_class}'. Must be one of: {}",
                VALID_ENGINE_CLASSES.join(", ")
            ));
        }

        let execution_mode = input
            .execution_mode
            .as_deref()
            .map(|s| s.trim().to_lowercase())
            .unwrap_or_else(|| inferred_mode.to_string());
        if !VALID_EXECUTION_MODES.contains(&execution_mode.as_str()) {
            return Err(format!(
                "Unsupported execution_mode '{execution_mode}'. Must be one of: {}",
                VALID_EXECUTION_MODES.join(", ")
            ));
        }

        // Least-privilege engine/mode consistency check
        if engine_class == "independent_auditor" && execution_mode == "worktree_mutation" {
            return Err(
                "Independent auditor engine cannot operate in worktree_mutation mode".to_string(),
            );
        }

        let display_name = input.display_name.trim().to_string();
        if display_name.len() < 3 || display_name.len() > 80 {
            return Err("display_name must be between 3 and 80 characters".to_string());
        }
        let description = input.description.trim().to_string();
        if description.len() < 10 {
            return Err("description must be at least 10 characters".to_string());
        }

        let forbids_mutation = execution_mode != "worktree_mutation"
            || matches!(
                role.as_str(),
                "REVIEWER"
                    | "SECURITY_AUDITOR"
                    | "SUPPLY_CHAIN_AUDITOR"
                    | "ACCESSIBILITY_AUDITOR"
                    | "SRE_ANALYST"
            );

        let mut sanitized_tools = Vec::new();
        for tool in input.allowed_tools {
            let t = tool.trim();
            if !ALL_KNOWN_TOOLS.contains(&t) {
                return Err(format!("Unknown tool capability '{t}'"));
            }
            if forbids_mutation && MUTATION_TOOLS.contains(&t) {
                return Err(format!(
                    "Role '{role}' (mode='{execution_mode}') is least-privilege non-mutating and cannot hold mutation tool '{t}'"
                ));
            }
            if !sanitized_tools.contains(&t.to_string()) {
                sanitized_tools.push(t.to_string());
            }
        }
        if sanitized_tools.is_empty() {
            return Err("Agent must have at least one permitted tool".to_string());
        }

        let capabilities: Vec<String> = input
            .capabilities
            .unwrap_or_else(|| vec![domain.clone(), role.to_lowercase()])
            .into_iter()
            .map(|c| c.trim().to_lowercase())
            .filter(|c| !c.is_empty())
            .collect();
        let file_scope_globs: Vec<String> = input
            .file_scope_globs
            .unwrap_or_default()
            .into_iter()
            .map(|g| g.trim().to_string())
            .filter(|g| !g.is_empty())
            .collect();
        let system_directive = input
            .system_directive
            .unwrap_or_default()
            .trim()
            .to_string();
        let default_privacy_level = input
            .default_privacy_level
            .unwrap_or_else(|| "internal".to_string());
        if !matches!(
            default_privacy_level.as_str(),
            "public" | "internal" | "restricted_local"
        ) {
            return Err("Invalid default_privacy_level".to_string());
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
        let caps_json = serde_json::to_string(&capabilities).map_err(|e| e.to_string())?;
        let globs_json = serde_json::to_string(&file_scope_globs).map_err(|e| e.to_string())?;

        sqlx::query(
            "INSERT INTO agents (
                id, role, domain, engine_class, execution_mode, display_name, description,
                status, enabled, capabilities_json, file_scope_globs_json, system_directive,
                default_privacy_level, allowed_tools_json, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'idle', 1, ?8, ?9, ?10, ?11, ?12, ?13, ?13)",
        )
        .bind(&id)
        .bind(&role)
        .bind(&domain)
        .bind(&engine_class)
        .bind(&execution_mode)
        .bind(&display_name)
        .bind(&description)
        .bind(&caps_json)
        .bind(&globs_json)
        .bind(&system_directive)
        .bind(&default_privacy_level)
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

    pub async fn match_specialists(
        &self,
        req: &CapabilityMatchRequest,
    ) -> Result<CapabilityMatchResult, String> {
        let all = self.list_agents().await.map_err(|e| e.to_string())?;
        Self::match_specialists_pure(&all, req)
    }

    pub fn match_specialists_pure(
        agents: &[AgentSummary],
        req: &CapabilityMatchRequest,
    ) -> Result<CapabilityMatchResult, String> {
        let enabled: Vec<&AgentSummary> = agents.iter().filter(|a| a.enabled).collect();
        if enabled.is_empty() {
            return Err("No enabled agents exist in the registry".to_string());
        }

        let mut desired_caps: Vec<String> = req
            .required_capabilities
            .iter()
            .map(|c| c.trim().to_lowercase())
            .filter(|c| !c.is_empty())
            .collect();

        if desired_caps.is_empty() && !req.text_hint.trim().is_empty() {
            desired_caps = infer_capabilities_from_text(&req.text_hint);
        }
        let desired_set: HashSet<&str> = desired_caps.iter().map(String::as_str).collect();
        let inferred_domain = infer_domain_from_caps(&desired_set);

        let primary_candidates: Vec<&&AgentSummary> = enabled
            .iter()
            .filter(|a| match req.task_mode.as_str() {
                "workspace_mutation" => a.execution_mode == "worktree_mutation",
                // Only deliverable engines emit verified Markdown deliverable artifacts
                "deliverable_artifact" => a.execution_mode == "deliverable_artifact",
                "readonly_audit" => a.execution_mode == "readonly_audit",
                _ => a.execution_mode == "worktree_mutation",
            })
            .collect();

        let Some((primary, primary_score)) = primary_candidates
            .into_iter()
            .map(|a| {
                let s = score_candidate(a, &desired_set, inferred_domain, &req.task_mode);
                (*a, s)
            })
            .max_by(|a, b| {
                a.1.partial_cmp(&b.1)
                    .unwrap_or(std::cmp::Ordering::Equal)
                    .then_with(|| b.0.id.cmp(&a.0.id))
            })
        else {
            return Err(format!(
                "No enabled specialist supports task_mode '{}'",
                req.task_mode
            ));
        };

        // Independent verifier must be an independent_auditor distinct from primary
        let verifier_candidates: Vec<&&AgentSummary> = enabled
            .iter()
            .filter(|a| a.engine_class == "independent_auditor" && a.id != primary.id)
            .collect();

        let (verifier, verifier_score) = verifier_candidates
            .into_iter()
            .map(|a| {
                let s = score_candidate(a, &desired_set, inferred_domain, "readonly_audit");
                (*a, s)
            })
            .max_by(|a, b| {
                a.1.partial_cmp(&b.1)
                    .unwrap_or(std::cmp::Ordering::Equal)
                    .then_with(|| b.0.id.cmp(&a.0.id))
            })
            .or_else(|| {
                enabled
                    .iter()
                    .find(|a| a.id == "reviewer" && a.id != primary.id)
                    .map(|a| (*a, 50.0))
            })
            .ok_or_else(|| {
                "No independent auditor agent is enabled to verify this task".to_string()
            })?;

        let summary = format!(
            "Matched primary @{} (score {:.1}, engine={}) -> verifier @{} (score {:.1}) for mode='{}'",
            primary.id,
            primary_score,
            primary.engine_class,
            verifier.id,
            verifier_score,
            req.task_mode
        );

        Ok(CapabilityMatchResult {
            primary_agent_id: primary.id.clone(),
            primary_score: (primary_score * 10.0).round() / 10.0,
            verifier_agent_id: verifier.id.clone(),
            verifier_score: (verifier_score * 10.0).round() / 10.0,
            inferred_capabilities: desired_caps,
            summary,
        })
    }

    pub async fn get_agent(&self, agent_id: &str) -> Result<Option<AgentSummary>, sqlx::Error> {
        let row = sqlx::query(
            "SELECT a.id, a.role, a.domain, a.engine_class, a.execution_mode,
                    a.display_name, a.description, a.status, a.enabled,
                    a.capabilities_json, a.file_scope_globs_json, a.system_directive,
                    a.default_privacy_level, a.current_task_id, a.current_attempt_id,
                    a.current_provider, a.current_model, a.current_operation,
                    a.allowed_tools_json, a.started_operation_at, a.updated_at,
                    (SELECT AVG(er.pass_rate) FROM evaluation_runs er WHERE er.agent_id = a.id) AS verified_pass_rate
             FROM agents a WHERE a.id = ?1",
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
        let caps_str: String = row.try_get("capabilities_json").unwrap_or_default();
        let capabilities: Vec<String> = serde_json::from_str(&caps_str).unwrap_or_default();
        let globs_str: String = row.try_get("file_scope_globs_json").unwrap_or_default();
        let file_scope_globs: Vec<String> = serde_json::from_str(&globs_str).unwrap_or_default();

        AgentSummary {
            id: row.get("id"),
            role: row.get("role"),
            domain: row
                .try_get("domain")
                .unwrap_or_else(|_| "software_engineering".to_string()),
            engine_class: row
                .try_get("engine_class")
                .unwrap_or_else(|_| "workspace_producer".to_string()),
            execution_mode: row
                .try_get("execution_mode")
                .unwrap_or_else(|_| "worktree_mutation".to_string()),
            display_name: row.get("display_name"),
            description: row.get("description"),
            status: row.get("status"),
            enabled: row.try_get::<i64, _>("enabled").unwrap_or(1) != 0,
            capabilities,
            file_scope_globs,
            system_directive: row.try_get("system_directive").unwrap_or_default(),
            default_privacy_level: row
                .try_get("default_privacy_level")
                .unwrap_or_else(|_| "internal".to_string()),
            verified_pass_rate: row.try_get("verified_pass_rate").ok().flatten(),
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

fn infer_defaults_from_role(role: &str) -> (&'static str, &'static str, &'static str) {
    match role {
        "BUILDER" | "REFACTORING_ENGINEER" | "CONTRACTS_ENGINEER" => (
            "software_engineering",
            "workspace_producer",
            "worktree_mutation",
        ),
        "REVIEWER" => ("qa", "independent_auditor", "readonly_audit"),
        "QA_ENGINEER" => ("qa", "independent_auditor", "readonly_audit"),
        "SECURITY_AUDITOR" | "SUPPLY_CHAIN_AUDITOR" => {
            ("cybersecurity", "independent_auditor", "readonly_audit")
        }
        "THREAT_MODELER" => ("cybersecurity", "advisory_planning", "deliverable_artifact"),
        "ARCHITECT" => (
            "software_engineering",
            "independent_auditor",
            "readonly_audit",
        ),
        "UI_UX_ARCHITECT" => ("design", "advisory_planning", "deliverable_artifact"),
        "ACCESSIBILITY_AUDITOR" => ("design", "independent_auditor", "readonly_audit"),
        "TECHNICAL_RESEARCHER" | "COMPARATIVE_ANALYST" => {
            ("research", "research_synthesis", "deliverable_artifact")
        }
        "DATA_ANALYST" | "AI_EVAL_ENGINEER" => {
            ("data_ai", "data_analytics", "deliverable_artifact")
        }
        "MEMORY_CURATOR" => ("data_ai", "advisory_planning", "deliverable_artifact"),
        "PRODUCT_STRATEGIST" => ("business", "advisory_planning", "deliverable_artifact"),
        "TECHNICAL_WRITER" => ("business", "workspace_producer", "worktree_mutation"),
        "DEVOPS_ENGINEER" => ("infrastructure", "workspace_producer", "worktree_mutation"),
        "SRE_ANALYST" => ("infrastructure", "independent_auditor", "readonly_audit"),
        "EXECUTIVE_PLANNER" => (
            "personal_assistance",
            "advisory_planning",
            "deliverable_artifact",
        ),
        "KNOWLEDGE_ASSISTANT" => (
            "personal_assistance",
            "research_synthesis",
            "deliverable_artifact",
        ),
        _ => (
            "software_engineering",
            "independent_auditor",
            "readonly_audit",
        ),
    }
}

fn infer_capabilities_from_text(text: &str) -> Vec<String> {
    // Whole-word / whole-phrase matching: pad a normalized token stream with spaces so
    // short keywords like "ci" or "sql" never falsely match inside "concise" or "sqlite".
    let normalized: String = text
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { ' ' })
        .collect();
    let padded = format!(
        " {} ",
        normalized.split_whitespace().collect::<Vec<_>>().join(" ")
    );
    let keyword_map: &[(&[&str], &str)] = &[
        (
            &[
                "security",
                "vulnerability",
                "owasp",
                "injection",
                "sql",
                "xss",
                "secret",
                "auth",
            ],
            "security_audit",
        ),
        (&["threat", "stride", "attack surface"], "threat_modeling"),
        (
            &["dependency", "lockfile", "sbom", "supply chain"],
            "supply_chain",
        ),
        (
            &["ui", "ux", "wireframe", "design token", "layout"],
            "ui_ux",
        ),
        (
            &["accessibility", "wcag", "aria", "contrast", "a11y"],
            "accessibility",
        ),
        (
            &["test", "pytest", "vitest", "regression", "edge case"],
            "test_automation",
        ),
        (
            &[
                "research",
                "documentation",
                "compare",
                "trade off",
                "tradeoff",
                "evaluate",
            ],
            "technical_research",
        ),
        (
            &[
                "csv",
                "dataset",
                "sqlite",
                "statistics",
                "metric",
                "analytics",
            ],
            "data_analysis",
        ),
        (
            &["prd", "product", "user story", "roadmap", "kpi"],
            "product_management",
        ),
        (
            &["readme", "changelog", "runbook", "technical doc"],
            "documentation",
        ),
        (
            &["docker", "ci", "cd", "pipeline", "deploy", "infra"],
            "devops",
        ),
        (
            &["incident", "root cause", "postmortem", "timeout", "sre"],
            "sre",
        ),
        (
            &[
                "schedule",
                "prioritize",
                "prioritized",
                "priorities",
                "checklist",
                "action plan",
                "daily",
                "personal",
                "agenda",
            ],
            "planning",
        ),
        (&["brief", "notes", "summary", "study"], "note_synthesis"),
        (&["refactor", "cleanup", "modularize"], "refactoring"),
        (&["openapi", "json schema", "contract"], "openapi"),
        (
            &[
                "rust",
                "python",
                "react",
                "typescript",
                "implement",
                "feature",
            ],
            "code_generation",
        ),
    ];

    let mut out = Vec::new();
    for (keywords, cap) in keyword_map {
        if keywords
            .iter()
            .any(|kw| padded.contains(&format!(" {kw} ")))
        {
            out.push((*cap).to_string());
        }
    }
    if out.is_empty() {
        out.push("code_generation".to_string());
    }
    out
}

fn infer_domain_from_caps(caps: &HashSet<&str>) -> Option<&'static str> {
    if caps.contains("security_audit")
        || caps.contains("threat_modeling")
        || caps.contains("supply_chain")
    {
        Some("cybersecurity")
    } else if caps.contains("ui_ux") || caps.contains("accessibility") {
        Some("design")
    } else if caps.contains("data_analysis") || caps.contains("llm_evaluation") {
        Some("data_ai")
    } else if caps.contains("technical_research") || caps.contains("comparative_analysis") {
        Some("research")
    } else if caps.contains("product_management") || caps.contains("documentation") {
        Some("business")
    } else if caps.contains("devops") || caps.contains("sre") {
        Some("infrastructure")
    } else if caps.contains("planning") || caps.contains("note_synthesis") {
        Some("personal_assistance")
    } else if caps.contains("test_automation") {
        Some("qa")
    } else if caps.contains("code_generation")
        || caps.contains("refactoring")
        || caps.contains("openapi")
    {
        Some("software_engineering")
    } else {
        None
    }
}

fn score_candidate(
    agent: &AgentSummary,
    desired_caps: &HashSet<&str>,
    inferred_domain: Option<&str>,
    requested_mode: &str,
) -> f64 {
    let cap_overlap = if desired_caps.is_empty() {
        0.5
    } else {
        let matches = agent
            .capabilities
            .iter()
            .filter(|c| desired_caps.contains(c.as_str()))
            .count();
        (matches as f64) / (desired_caps.len() as f64)
    };

    let pass_rate = agent.verified_pass_rate.unwrap_or(0.85).clamp(0.0, 1.0);
    let domain_bonus = if inferred_domain == Some(agent.domain.as_str()) {
        15.0
    } else {
        0.0
    };
    let mode_exact_bonus = if (requested_mode == "deliverable_artifact"
        && agent.execution_mode == "deliverable_artifact")
        || (requested_mode == "workspace_mutation" && agent.execution_mode == "worktree_mutation")
        || (requested_mode == "readonly_audit" && agent.execution_mode == "readonly_audit")
    {
        5.0
    } else {
        0.0
    };
    let idle_bonus = if agent.status == "idle" { 10.0 } else { 0.0 };

    (50.0 * cap_overlap) + (25.0 * pass_rate) + domain_bonus + mode_exact_bonus + idle_bonus
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_catalogue_covers_all_nine_domains_cleanly() {
        let catalogue = AgentService::load_embedded_catalogue();
        assert_eq!(catalogue.len(), 22);

        let domains: HashSet<&str> = catalogue.iter().map(|s| s.domain.as_str()).collect();
        for expected in VALID_DOMAINS {
            assert!(
                domains.contains(expected),
                "Catalogue missing domain {expected}"
            );
        }

        for item in &catalogue {
            assert!(VALID_ENGINE_CLASSES.contains(&item.engine_class.as_str()));
            assert!(VALID_EXECUTION_MODES.contains(&item.execution_mode.as_str()));
            for tool in &item.allowed_tools {
                assert!(
                    ALL_KNOWN_TOOLS.contains(&tool.as_str()),
                    "Unknown tool {tool} in {}",
                    item.id
                );
                if item.execution_mode != "worktree_mutation" {
                    assert!(
                        !MUTATION_TOOLS.contains(&tool.as_str()),
                        "Non-mutating specialist {} holds mutation tool {tool}",
                        item.id
                    );
                }
            }
        }
    }

    #[test]
    fn capability_matcher_pairs_domain_specialist_with_independent_auditor() {
        let catalogue = AgentService::load_embedded_catalogue();
        let summaries: Vec<AgentSummary> = catalogue
            .into_iter()
            .map(|t| AgentSummary {
                id: t.id,
                role: t.role,
                domain: t.domain,
                engine_class: t.engine_class,
                execution_mode: t.execution_mode,
                display_name: t.display_name,
                description: t.description,
                status: "idle".to_string(),
                enabled: true,
                capabilities: t.capabilities,
                file_scope_globs: t.file_scope_globs,
                system_directive: t.system_directive,
                default_privacy_level: t.default_privacy_level,
                verified_pass_rate: Some(0.95),
                current_task_id: None,
                current_attempt_id: None,
                current_provider: None,
                current_model: None,
                current_operation: None,
                allowed_tools: t.allowed_tools,
                started_operation_at: None,
                updated_at: "2026-12-30T00:00:00Z".to_string(),
            })
            .collect();

        let matched = AgentService::match_specialists_pure(
            &summaries,
            &CapabilityMatchRequest {
                task_mode: "deliverable_artifact".to_string(),
                required_capabilities: vec![],
                privacy_level: "restricted_local".to_string(),
                text_hint: "Profile CSV dataset statistics and SQLite anomalies".to_string(),
            },
        )
        .expect("must match");

        assert_eq!(matched.primary_agent_id, "data-analyst");
        assert_ne!(matched.primary_agent_id, matched.verifier_agent_id);

        // Regression: "concise" must not trigger devops ("ci"), and deliverable tasks must
        // strictly route to deliverable_artifact specialists.
        let planner = AgentService::match_specialists_pure(
            &summaries,
            &CapabilityMatchRequest {
                task_mode: "deliverable_artifact".to_string(),
                required_capabilities: vec![],
                privacy_level: "restricted_local".to_string(),
                text_hint: "Prioritize KRAVEN 8GB VRAM operational checklist. Read PROGRESS.md and produce a concise prioritized operational checklist.".to_string(),
            },
        )
        .expect("must match");
        assert_eq!(planner.primary_agent_id, "executive-planner");
        let primary = summaries
            .iter()
            .find(|a| a.id == planner.primary_agent_id)
            .unwrap();
        assert_eq!(primary.execution_mode, "deliverable_artifact");
    }
}
