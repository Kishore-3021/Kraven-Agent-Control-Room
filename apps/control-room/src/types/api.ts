export type NavigationSection =
  | "overview"
  | "agents"
  | "tasks"
  | "activity"
  | "models"
  | "memory"
  | "analytics"
  | "approvals"
  | "settings";

export type TaskStatus =
  | "queued"
  | "preparing_workspace"
  | "building"
  | "reviewing"
  | "revision_requested"
  | "awaiting_approval"
  | "paused"
  | "completed"
  | "failed"
  | "cancelled";

export type PrivacyLevel = "public" | "internal" | "restricted_local";
export type ComplexityHint = "lightweight" | "standard" | "complex";
export type TaskMode =
  | "workspace_mutation"
  | "deliverable_artifact"
  | "readonly_audit";
export type AssignmentMode = "manual" | "capability_auto";
export type SpecialistDomain =
  | "software_engineering"
  | "cybersecurity"
  | "design"
  | "qa"
  | "research"
  | "data_ai"
  | "business"
  | "infrastructure"
  | "personal_assistance";
export type EngineClass =
  | "workspace_producer"
  | "independent_auditor"
  | "research_synthesis"
  | "data_analytics"
  | "advisory_planning";
export type ExecutionMode =
  | "worktree_mutation"
  | "readonly_audit"
  | "deliverable_artifact";

export interface OllamaDiscoveredModel {
  name: string;
  size_bytes: number;
  parameter_size?: string | null;
  quantization_level?: string | null;
}

export interface OllamaLoadedModel {
  name: string;
  size_vram_bytes: number;
  size_bytes?: number;
}

export interface SystemHealth {
  status: "healthy" | "degraded" | "unhealthy";
  timestamp: string;
  database: { status: string; engine: string };
  agent_runtime: {
    status: string;
    url: string;
    detail: Record<string, unknown>;
  };
  providers: {
    gemini: {
      status: string;
      configured: boolean;
      enabled: boolean;
      default_builder_model?: string;
      default_reviewer_model?: string;
    };
    ollama: {
      status: string;
      enabled: boolean;
      base_url?: string;
      default_builder_model?: string;
      default_reviewer_model?: string;
      available_models: OllamaDiscoveredModel[];
      loaded_models: OllamaLoadedModel[];
    };
  };
  host_resources: {
    cpu_usage_percent: number;
    memory_used_mb: number;
    memory_total_mb: number;
    memory_usage_percent: number;
  };
}

export interface AgentSummary {
  id: string;
  role: string;
  domain?: SpecialistDomain | string;
  engine_class?: EngineClass | string;
  execution_mode?: ExecutionMode | string;
  display_name: string;
  description: string;
  status: "idle" | "executing" | "waiting_approval" | "paused" | "error" | "offline";
  enabled?: boolean;
  capabilities?: string[];
  file_scope_globs?: string[];
  system_directive?: string;
  default_privacy_level?: PrivacyLevel | string;
  verified_pass_rate?: number | null;
  current_task_id: string | null;
  current_attempt_id: string | null;
  current_provider: string | null;
  current_model: string | null;
  current_operation: string | null;
  allowed_tools: string[];
  started_operation_at: string | null;
  updated_at: string;
}

export interface CatalogueSpecialist {
  id: string;
  role: string;
  domain: SpecialistDomain | string;
  engine_class: EngineClass | string;
  execution_mode: ExecutionMode | string;
  display_name: string;
  description: string;
  capabilities: string[];
  allowed_tools: string[];
  file_scope_globs: string[];
  default_privacy_level: PrivacyLevel | string;
  flagship: boolean;
  system_directive: string;
  registered: boolean;
  enabled: boolean;
}

export interface CapabilityMatchResult {
  primary_agent_id: string;
  primary_score: number;
  verifier_agent_id: string;
  verifier_score: number;
  inferred_capabilities: string[];
  summary: string;
}

export interface AgentMessageRecord {
  id: string;
  task_id: string;
  attempt_id: string | null;
  revision_number: number;
  from_agent_id: string;
  to_agent_id: string;
  message_type: string;
  summary: string;
  structured_content: Record<string, unknown>;
  created_at: string;
}

export interface ToolExecutionRecord {
  id: string;
  task_id: string;
  attempt_id: string;
  agent_id: string;
  turn_number: number;
  tool_name: string;
  arguments_redacted: Record<string, unknown>;
  status: string;
  exit_code: number | null;
  duration_ms: number;
  output_preview: string | null;
  approval_id: string | null;
  created_at: string;
}

export interface AgentAttemptHistoryItem {
  id: string;
  task_id: string;
  phase: "build" | "review";
  revision_number: number;
  attempt_number: number;
  provider: string;
  model_name: string;
  routing_reason?: string;
  status: string;
  turn_count: number;
  decision_summary: string | null;
  report?: Record<string, unknown> | null;
  error_code: string | null;
  error_message: string | null;
  started_at: string;
  ended_at: string | null;
}

export interface AgentDetail {
  agent: AgentSummary;
  recent_messages: AgentMessageRecord[];
  recent_tools: ToolExecutionRecord[];
  execution_history: AgentAttemptHistoryItem[];
  recent_errors: Array<{
    event_id: string;
    timestamp: string;
    event_type: string;
    summary: string;
    task_id: string | null;
  }>;
}

export interface TaskSummary {
  id: string;
  title: string;
  description: string;
  acceptance_criteria: string[];
  status: TaskStatus;
  task_mode?: TaskMode;
  assignment_mode?: AssignmentMode;
  required_capabilities?: string[];
  matched_score_summary?: string | null;
  assigned_agent_id: string | null;
  builder_agent_id?: string;
  reviewer_agent_id?: string;
  privacy_level: PrivacyLevel;
  complexity_hint: ComplexityHint;
  preferred_provider: "auto" | "gemini" | "ollama";
  preferred_model: string | null;
  target_workspace_path: string;
  isolated_worktree_path: string | null;
  git_branch_name: string | null;
  base_commit_sha: string | null;
  is_git_worktree: boolean;
  current_revision: number;
  max_revisions: number;
  max_turns_per_attempt: number;
  timeout_seconds: number;
  budget_usd: number | null;
  spent_est_usd: number;
  correlation_id: string;
  failure_code: string | null;
  failure_message: string | null;
  final_summary: string | null;
  created_at: string;
  updated_at: string;
  started_at: string | null;
  completed_at: string | null;
}

export interface TaskCreateInput {
  title: string;
  description: string;
  acceptance_criteria: string[];
  target_workspace_path: string;
  privacy_level: PrivacyLevel;
  complexity_hint: ComplexityHint;
  preferred_provider: "auto" | "gemini" | "ollama";
  preferred_model?: string | null;
  builder_agent_id?: string;
  reviewer_agent_id?: string;
  task_mode?: TaskMode;
  assignment_mode?: AssignmentMode;
  required_capabilities?: string[];
  max_revisions?: number;
  max_turns_per_attempt?: number;
  timeout_seconds?: number;
  budget_usd?: number | null;
}

export interface ArtifactRecord {
  id: string;
  task_id: string;
  attempt_id: string | null;
  producer_agent_id: string | null;
  artifact_type:
    | "git_diff"
    | "file_snapshot"
    | "test_report"
    | "builder_report"
    | "reviewer_report"
    | "workspace_manifest";
  name: string;
  relative_path: string | null;
  mime_type: string;
  size_bytes: number;
  sha256_hex: string;
  summary: Record<string, unknown>;
  created_at: string;
}

export interface ApprovalRecord {
  id: string;
  task_id: string;
  attempt_id: string | null;
  requesting_agent_id: string;
  action_type: string;
  risk_level: "low" | "medium" | "high" | "critical";
  reason: string;
  proposed_changes: Record<string, unknown>;
  action_sha256: string;
  status: "pending" | "approved" | "rejected" | "expired" | "cancelled";
  decision_note: string | null;
  decided_at: string | null;
  expires_at: string;
  created_at: string;
}

export interface ModelRequestRecord {
  id: string;
  attempt_id: string | null;
  agent_id: string | null;
  turn_number: number;
  provider: string;
  model_name: string;
  status: string;
  latency_ms: number;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  thinking_tokens: number | null;
  total_tokens: number | null;
  estimated_cost_usd: number | null;
  is_cost_estimate: boolean;
  created_at: string;
}

export interface ReviewerFinding {
  id: string;
  severity: "critical" | "major" | "minor" | "suggestion";
  category: string;
  title: string;
  description: string;
  evidence: {
    file_path: string;
    line_start?: number | null;
    line_end?: number | null;
    snippet_or_output: string;
  };
  impact: string;
  recommended_correction: string;
  verification_method: string;
}

export interface TaskDetail {
  task: TaskSummary;
  attempts: AgentAttemptHistoryItem[];
  messages: AgentMessageRecord[];
  artifacts: ArtifactRecord[];
  approvals: ApprovalRecord[];
  tool_executions: ToolExecutionRecord[];
  model_requests: ModelRequestRecord[];
}

export interface EventEnvelope {
  seq: number;
  event_id: string;
  timestamp: string;
  event_type: string;
  category: string;
  source: string;
  correlation_id: string;
  task_id: string | null;
  attempt_id: string | null;
  agent_id: string | null;
  severity: "debug" | "info" | "warn" | "error";
  summary: string;
  replayed?: boolean;
  payload: Record<string, unknown>;
}

export interface OverviewSnapshot {
  latest_event_seq: number;
  system_health: SystemHealth;
  task_counts: {
    queued: number;
    running: number;
    awaiting_approval: number;
    paused: number;
    completed: number;
    failed: number;
    cancelled: number;
  };
  pending_approvals_count: number;
  agents: AgentSummary[];
  routing_summary: {
    default_mode: string;
    prefer_cross_provider_review: boolean;
    ollama_max_concurrent_requests: number;
  };
  recent_events: EventEnvelope[];
}

export interface ProviderConfigRecord {
  provider: "gemini" | "ollama";
  enabled: boolean;
  base_url: string | null;
  default_builder_model: string;
  default_reviewer_model: string;
  timeout_seconds: number;
  max_retries: number;
  max_concurrency: number;
  pricing: Record<string, { input_per_1m_usd: number; output_per_1m_usd: number }>;
  last_health_status: string;
  last_health_detail: Record<string, unknown>;
  last_health_checked_at: string | null;
  updated_at: string;
}

export interface ModelTarget {
  provider: "gemini" | "ollama";
  model: string;
}

export interface RoleRoutingProfile {
  lightweight: ModelTarget;
  standard: ModelTarget;
  complex: ModelTarget;
  local_restricted: ModelTarget;
}

export interface RoutingPolicy {
  default_mode: "hybrid_auto" | "cloud_preferred" | "local_only";
  enforce_restricted_local_gate: boolean;
  allow_cloud_to_local_fallback: boolean;
  allow_local_to_cloud_fallback_for_non_private: boolean;
  prefer_cross_provider_review: boolean;
  daily_cloud_budget_usd: number | null;
  ollama_max_concurrent_requests: number;
  role_rules: Record<string, RoleRoutingProfile>;
}

export interface ModelUsageSummary {
  provider: string;
  model_name: string;
  total_requests: number;
  succeeded_requests: number;
  failed_requests: number;
  avg_latency_ms: number;
  max_latency_ms: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  estimated_cost_usd: number | null;
  is_estimate: boolean;
}

export interface MemoryEntry {
  id: string;
  scope: "project_shared" | "agent_private";
  owner_agent_id: string | null;
  category:
    | "architecture_decision"
    | "project_convention"
    | "approved_lesson"
    | "working_note"
    | "defect_pattern";
  title: string;
  content: string;
  tags: string[];
  source_task_id: string | null;
  approved: boolean;
  expires_at: string | null;
  last_accessed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface UsageAnalytics {
  by_model: ModelUsageSummary[];
  task_outcomes: Array<{ status: string; count: number; avg_revisions: number }>;
  recent_requests: Array<{
    id: string;
    provider: string;
    model_name: string;
    latency_ms: number;
    total_tokens: number;
    estimated_cost_usd: number | null;
    status: string;
    created_at: string;
  }>;
}

export interface RegisterAgentInput {
  id: string;
  role: string;
  display_name: string;
  description: string;
  allowed_tools: string[];
  domain?: SpecialistDomain | string;
  engine_class?: EngineClass | string;
  execution_mode?: ExecutionMode | string;
  capabilities?: string[];
  file_scope_globs?: string[];
  system_directive?: string;
  default_privacy_level?: PrivacyLevel;
}

export interface WorkflowEvaluationReport {
  provider: string;
  builder_model: string;
  reviewer_model: string;
  suite_id?: string;
  total_cases: number;
  passed_cases: number;
  pass_rate: number;
  avg_duration_ms: number;
  outcomes: Array<{
    case_id: string;
    passed: boolean;
    turns_used: number;
    duration_ms: number;
    detail: string;
    agent_id?: string;
    domain?: string;
    engine_class?: string;
    grader_used?: string;
  }>;
  operator_recommendations: string[];
}

export interface EvaluationRunRecord {
  event_id: string;
  timestamp: string;
  summary: string;
  report: WorkflowEvaluationReport;
}
