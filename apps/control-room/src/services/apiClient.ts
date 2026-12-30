import type {
  AgentDetail,
  AgentSummary,
  ApprovalRecord,
  ArtifactRecord,
  CapabilityMatchResult,
  CatalogueSpecialist,
  EvaluationRunRecord,
  EventEnvelope,
  MemoryEntry,
  ModelUsageSummary,
  OverviewSnapshot,
  ProviderConfigRecord,
  RegisterAgentInput,
  RoutingPolicy,
  SystemHealth,
  TaskCreateInput,
  TaskDetail,
  TaskMode,
  TaskSummary,
  UsageAnalytics,
  WorkflowEvaluationReport,
} from "../types/api";

const BASE_HTTP_URL =
  import.meta.env.VITE_CONTROL_PLANE_HTTP_URL?.replace(/\/$/, "") ||
  "http://127.0.0.1:8080";

export const BASE_WS_URL =
  import.meta.env.VITE_CONTROL_PLANE_WS_URL || "ws://127.0.0.1:8080/api/v1/ws";

export class ApiClientError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = "ApiClientError";
    this.code = code;
    this.status = status;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${BASE_HTTP_URL}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers || {}),
    },
  });

  if (response.status === 204) {
    return undefined as T;
  }

  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const code = body?.error?.code || `HTTP_${response.status}`;
    const msg = body?.error?.message || response.statusText || "Request failed";
    throw new ApiClientError(code, msg, response.status);
  }
  return body as T;
}

export const apiClient = {
  getHealth: () => request<SystemHealth>("/api/v1/health"),
  getOverview: () => request<OverviewSnapshot>("/api/v1/overview"),
  emergencyStop: () =>
    request<{ status: string; cancelled_attempts: string[] }>(
      "/api/v1/system/emergency-stop",
      { method: "POST" }
    ),

  listAgents: () => request<{ agents: AgentSummary[] }>("/api/v1/agents"),
  getSpecialistCatalogue: () =>
    request<{
      domains: string[];
      engine_classes: string[];
      specialists: CatalogueSpecialist[];
    }>("/api/v1/agents/catalogue"),
  activateCatalogueSpecialist: (agentId: string) =>
    request<AgentSummary>(
      `/api/v1/agents/catalogue/${encodeURIComponent(agentId)}/activate`,
      { method: "POST" }
    ),
  activateFlagshipWorkforce: () =>
    request<{ activated: AgentSummary[] }>(
      "/api/v1/agents/catalogue/activate-flagships",
      { method: "POST" }
    ),
  updateAgent: (
    agentId: string,
    input: {
      enabled?: boolean;
      system_directive?: string;
      capabilities?: string[];
    }
  ) =>
    request<AgentSummary>(`/api/v1/agents/${encodeURIComponent(agentId)}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    }),
  previewCapabilityMatch: (input: {
    task_mode: TaskMode;
    required_capabilities?: string[];
    privacy_level?: string;
    text_hint?: string;
  }) =>
    request<CapabilityMatchResult>("/api/v1/agents/match", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  registerAgent: (input: RegisterAgentInput) =>
    request<AgentSummary>("/api/v1/agents", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  getAgentDetail: (agentId: string) =>
    request<AgentDetail>(`/api/v1/agents/${encodeURIComponent(agentId)}`),

  listTasks: (status?: string) => {
    const qs = status ? `?status=${encodeURIComponent(status)}&limit=100` : "?limit=100";
    return request<{ tasks: TaskSummary[] }>(`/api/v1/tasks${qs}`);
  },
  createTask: (input: TaskCreateInput, idempotencyKey?: string) =>
    request<TaskSummary>("/api/v1/tasks", {
      method: "POST",
      headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined,
      body: JSON.stringify(input),
    }),
  getTaskDetail: (taskId: string) =>
    request<TaskDetail>(`/api/v1/tasks/${encodeURIComponent(taskId)}`),
  pauseTask: (taskId: string) =>
    request<TaskSummary>(`/api/v1/tasks/${encodeURIComponent(taskId)}/pause`, {
      method: "POST",
    }),
  resumeTask: (taskId: string) =>
    request<TaskSummary>(`/api/v1/tasks/${encodeURIComponent(taskId)}/resume`, {
      method: "POST",
    }),
  cancelTask: (taskId: string) =>
    request<TaskSummary>(`/api/v1/tasks/${encodeURIComponent(taskId)}/cancel`, {
      method: "POST",
    }),
  retryTask: (taskId: string) =>
    request<TaskSummary>(`/api/v1/tasks/${encodeURIComponent(taskId)}/retry`, {
      method: "POST",
    }),
  rollbackTask: (taskId: string) =>
    request<TaskSummary>(`/api/v1/tasks/${encodeURIComponent(taskId)}/rollback`, {
      method: "POST",
    }),
  getArtifactContent: (artifactId: string) =>
    request<{ artifact: ArtifactRecord; content: string }>(
      `/api/v1/artifacts/${encodeURIComponent(artifactId)}/content`
    ),

  listEvents: (params?: {
    after_seq?: number;
    task_id?: string;
    agent_id?: string;
    category?: string;
    limit?: number;
  }) => {
    const sp = new URLSearchParams();
    if (params?.after_seq !== undefined) sp.set("after_seq", String(params.after_seq));
    if (params?.task_id) sp.set("task_id", params.task_id);
    if (params?.agent_id) sp.set("agent_id", params.agent_id);
    if (params?.category) sp.set("category", params.category);
    sp.set("limit", String(params?.limit || 150));
    return request<{ latest_event_seq: number; events: EventEnvelope[] }>(
      `/api/v1/events?${sp.toString()}`
    );
  },

  getModelsStatus: () =>
    request<{
      providers_health: SystemHealth["providers"];
      provider_configs: ProviderConfigRecord[];
      usage_by_model: ModelUsageSummary[];
    }>("/api/v1/models/status"),
  probeProviderHealth: (provider: "gemini" | "ollama") =>
    request<{
      providers_health: SystemHealth["providers"];
      provider_configs: ProviderConfigRecord[];
      usage_by_model: ModelUsageSummary[];
    }>(`/api/v1/models/providers/${provider}/health-check`, { method: "POST" }),
  updateProviderConfig: (
    provider: "gemini" | "ollama",
    update: Partial<ProviderConfigRecord>
  ) =>
    request<ProviderConfigRecord>(`/api/v1/models/providers/${provider}/config`, {
      method: "POST",
      body: JSON.stringify(update),
    }),
  getRoutingPolicy: () => request<RoutingPolicy>("/api/v1/models/routing-policy"),
  updateRoutingPolicy: (policy: RoutingPolicy) =>
    request<RoutingPolicy>("/api/v1/models/routing-policy", {
      method: "PUT",
      body: JSON.stringify(policy),
    }),

  listApprovals: (status?: string) => {
    const qs = status ? `?status=${encodeURIComponent(status)}` : "";
    return request<{ approvals: ApprovalRecord[] }>(`/api/v1/approvals${qs}`);
  },
  decideApproval: (
    approvalId: string,
    decision: "approved" | "rejected",
    note?: string
  ) =>
    request<ApprovalRecord>(
      `/api/v1/approvals/${encodeURIComponent(approvalId)}/decide`,
      {
        method: "POST",
        body: JSON.stringify({ decision, note }),
      }
    ),

  listMemory: (params?: { scope?: string; owner_agent_id?: string; query?: string }) => {
    const sp = new URLSearchParams();
    if (params?.scope) sp.set("scope", params.scope);
    if (params?.owner_agent_id) sp.set("owner_agent_id", params.owner_agent_id);
    if (params?.query) sp.set("query", params.query);
    const qs = sp.toString() ? `?${sp.toString()}` : "";
    return request<{ entries: MemoryEntry[] }>(`/api/v1/memory${qs}`);
  },
  createMemory: (input: {
    scope: "project_shared" | "agent_private";
    owner_agent_id?: string | null;
    category: MemoryEntry["category"];
    title: string;
    content: string;
    tags: string[];
  }) =>
    request<MemoryEntry>("/api/v1/memory", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  updateMemory: (
    memoryId: string,
    input: Partial<Pick<MemoryEntry, "title" | "content" | "tags" | "approved" | "category">>
  ) =>
    request<MemoryEntry>(`/api/v1/memory/${encodeURIComponent(memoryId)}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    }),
  deleteMemory: (memoryId: string) =>
    request<void>(`/api/v1/memory/${encodeURIComponent(memoryId)}`, {
      method: "DELETE",
    }),

  getUsageAnalytics: () => request<UsageAnalytics>("/api/v1/analytics/usage"),
  listEvaluations: () =>
    request<{ evaluations: EvaluationRunRecord[] }>(
      "/api/v1/analytics/evaluations"
    ),
  runEvaluations: (input: {
    provider: "ollama" | "gemini";
    builder_model?: string;
    reviewer_model?: string;
    suite_id?: string;
    agent_id?: string;
  }) =>
    request<WorkflowEvaluationReport>("/api/v1/analytics/evaluations", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  getSettings: () =>
    request<{
      settings: Record<
        string,
        { value: Record<string, unknown>; description: string; updated_at: string }
      >;
      workspace_defaults: {
        repo_root: string;
        workspaces_dir: string;
        artifacts_dir: string;
      };
    }>("/api/v1/settings"),
  patchSettings: (updates: Record<string, unknown>) =>
    request<{
      settings: Record<
        string,
        { value: Record<string, unknown>; description: string; updated_at: string }
      >;
      workspace_defaults: {
        repo_root: string;
        workspaces_dir: string;
        artifacts_dir: string;
      };
    }>("/api/v1/settings", {
      method: "PATCH",
      body: JSON.stringify(updates),
    }),
};
