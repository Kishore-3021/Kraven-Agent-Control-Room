import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  StatusBadge,
  formatRelativeTime,
  formatTimestamp,
} from "../../components/StatusBadge";
import {
  AgentsIcon,
  PlusIcon,
  TerminalIcon,
} from "../../components/ui/Icons";
import {
  Button,
  EmptyState,
  Input,
  MetricCard,
  PageHeader,
  Select,
  Surface,
  SurfaceHeader,
} from "../../components/ui/Primitives";
import { apiClient } from "../../services/apiClient";
import { useControlRoom } from "../../stores/controlRoomStore";
import type {
  AgentDetail,
  RegisterAgentInput,
  ToolExecutionRecord,
} from "../../types/api";

const READONLY_TOOL_PRESET = [
  "list_directory",
  "read_file",
  "search_workspace",
  "git_status",
  "git_diff",
  "run_tests",
];

const BUILDER_TOOL_PRESET = [
  ...READONLY_TOOL_PRESET,
  "write_file",
  "apply_patch",
  "delete_file",
  "run_restricted_cmd",
];

function summarizeToolArgs(args: Record<string, unknown>): string {
  const entries = Object.entries(args || {});
  if (entries.length === 0) return "no arguments";
  return entries
    .slice(0, 3)
    .map(([k, v]) => {
      const str =
        typeof v === "string"
          ? v.length > 48
            ? `${v.slice(0, 45)}...`
            : v
          : JSON.stringify(v);
      return `${k}=${str}`;
    })
    .join(" · ");
}

function ToolCallRow({ tool }: { tool: ToolExecutionRecord }) {
  const [expanded, setExpanded] = useState(false);
  const hasLongOutput = Boolean(
    tool.output_preview && tool.output_preview.split("\n").length > 3
  );

  return (
    <div className="p-3.5 text-xs space-y-1.5 hover:bg-[#14161D]/60 transition-colors">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <TerminalIcon className="w-3.5 h-3.5 text-[#A78BFA]" />
          <span className="font-mono font-semibold text-[#F3F4F6]">
            {tool.tool_name}
          </span>
          <span className="text-[10px] font-mono text-[#6B7280]">
            turn #{tool.turn_number}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <span className="font-mono text-[11px] text-[#9CA3AF] tabular-nums">
            {tool.duration_ms}ms
            {tool.exit_code !== null ? ` · exit ${tool.exit_code}` : ""}
          </span>
          <StatusBadge status={tool.status} />
        </div>
      </div>

      <div className="font-mono text-[11px] text-[#9CA3AF] break-all">
        {summarizeToolArgs(tool.arguments_redacted)}
      </div>

      {tool.output_preview && (
        <div className="space-y-1">
          <pre
            className={`p-2.5 rounded-md bg-[#0B0C0F] border border-[#222530] text-[11px] font-mono text-[#D1D5DB] overflow-x-auto ${
              expanded ? "max-h-72" : "max-h-16 overflow-y-hidden"
            }`}
          >
            {tool.output_preview}
          </pre>
          {hasLongOutput && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="text-[11px] font-mono text-[#A78BFA] hover:text-[#C4B5FD] cursor-pointer"
            >
              {expanded ? "Collapse output" : "Expand full output"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function AgentsView() {
  const { state, dispatch, refreshAll } = useControlRoom();
  const [detail, setDetail] = useState<AgentDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [showRegister, setShowRegister] = useState(false);
  const [regId, setRegId] = useState("");
  const [regRole, setRegRole] =
    useState<RegisterAgentInput["role"]>("SECURITY_AUDITOR");
  const [regName, setRegName] = useState("");
  const [regDesc, setRegDesc] = useState("");
  const [regError, setRegError] = useState<string | null>(null);
  const [regBusy, setRegBusy] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    apiClient
      .getAgentDetail(state.selectedAgentId)
      .then((res) => {
        if (active) setDetail(res);
      })
      .catch(() => {
        if (active) setDetail(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [state.selectedAgentId, state.latestEventSeq]);

  const agent = detail?.agent;

  const perfMetrics = useMemo(() => {
    const history = detail?.execution_history || [];
    const tools = detail?.recent_tools || [];
    const totalAttempts = history.length;
    const succeeded = history.filter((h) =>
      ["succeeded", "completed", "pass"].includes(h.status.toLowerCase())
    ).length;
    const successRate =
      totalAttempts > 0 ? Math.round((succeeded / totalAttempts) * 100) : null;
    const avgTurns =
      totalAttempts > 0
        ? (
            history.reduce((sum, h) => sum + h.turn_count, 0) / totalAttempts
          ).toFixed(1)
        : "0.0";
    const avgToolMs =
      tools.length > 0
        ? Math.round(
            tools.reduce((sum, t) => sum + t.duration_ms, 0) / tools.length
          )
        : 0;
    return {
      totalAttempts,
      succeeded,
      successRate,
      avgTurns,
      toolCount: tools.length,
      avgToolMs,
    };
  }, [detail]);

  const handleRegisterAgent = async (e: FormEvent) => {
    e.preventDefault();
    setRegError(null);
    setRegBusy(true);
    try {
      const allowed_tools =
        regRole === "BUILDER" ? BUILDER_TOOL_PRESET : READONLY_TOOL_PRESET;
      const created = await apiClient.registerAgent({
        id: regId.trim().toLowerCase(),
        role: regRole,
        display_name: regName.trim(),
        description: regDesc.trim(),
        allowed_tools,
      });
      await refreshAll();
      setShowRegister(false);
      setRegId("");
      setRegName("");
      setRegDesc("");
      dispatch({ type: "NAVIGATE", section: "agents", agentId: created.id });
    } catch (err) {
      setRegError(
        err instanceof Error ? err.message : "Failed registering agent"
      );
    } finally {
      setRegBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="02 · Agent Fleet & Capabilities"
        title="Agent Monitoring & Specialist Registry"
        subtitle="Inspect live agent assignments, model bindings, tool execution audit trails, inter-agent handoffs, and register least-privilege specialist agents."
        actions={
          <Button
            variant={showRegister ? "secondary" : "primary"}
            size="sm"
            icon={!showRegister ? <PlusIcon className="w-3.5 h-3.5" /> : undefined}
            onClick={() => setShowRegister((v) => !v)}
          >
            {showRegister ? "Close Form" : "+ Register Specialist Agent"}
          </Button>
        }
      />

      {showRegister && (
        <Surface className="p-4">
          <form onSubmit={handleRegisterAgent} className="space-y-3.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-mono uppercase tracking-wider text-[#C4B5FD]">
                Register New Specialist Agent (Least-Privilege Enforced)
              </div>
              <span className="text-[11px] font-mono text-[#6B7280]">
                Persisted in SQLite <code>agents</code> registry
              </span>
            </div>

            {regError && (
              <div className="rounded-md border border-[#EF4444]/40 bg-[#EF4444]/10 p-2.5 text-[#FCA5A5]">
                {regError}
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <label className="block text-[#D1D5DB] font-medium mb-1">
                  Agent ID (slug)
                </label>
                <Input
                  type="text"
                  value={regId}
                  onChange={(e) => setRegId(e.target.value)}
                  placeholder="e.g., perf-auditor"
                  className="font-mono"
                  required
                />
              </div>
              <div>
                <label className="block text-[#D1D5DB] font-medium mb-1">
                  Specialist Role
                </label>
                <Select
                  value={regRole}
                  onChange={(e) =>
                    setRegRole(e.target.value as RegisterAgentInput["role"])
                  }
                >
                  <option value="SECURITY_AUDITOR">
                    SECURITY_AUDITOR (Read-Only + Tests)
                  </option>
                  <option value="ARCHITECT">
                    ARCHITECT (Read-Only + Tests)
                  </option>
                  <option value="QA_ENGINEER">
                    QA_ENGINEER (Read-Only + Tests)
                  </option>
                  <option value="REVIEWER">REVIEWER (Read-Only + Tests)</option>
                  <option value="BUILDER">
                    BUILDER (Isolated Worktree Write + Tests)
                  </option>
                </Select>
              </div>
              <div>
                <label className="block text-[#D1D5DB] font-medium mb-1">
                  Display Name
                </label>
                <Input
                  type="text"
                  value={regName}
                  onChange={(e) => setRegName(e.target.value)}
                  placeholder="e.g., Performance Auditor"
                  required
                />
              </div>
            </div>

            <div>
              <label className="block text-[#D1D5DB] font-medium mb-1">
                Role Description &amp; Mandate
              </label>
              <Input
                type="text"
                value={regDesc}
                onChange={(e) => setRegDesc(e.target.value)}
                placeholder="Audits patches for algorithmic regressions, memory leaks, N+1 queries, and missing benchmarks."
                required
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-mono text-[11px] text-[#6B7280] mr-1">
                  Permitted Tools:
                </span>
                {(regRole === "BUILDER"
                  ? BUILDER_TOOL_PRESET
                  : READONLY_TOOL_PRESET
                ).map((tool) => (
                  <span
                    key={tool}
                    className="px-2 py-0.5 rounded bg-[#14161D] border border-[#222530] font-mono text-[10px] text-[#9CA3AF]"
                  >
                    {tool}
                  </span>
                ))}
              </div>
              <Button type="submit" variant="primary" disabled={regBusy}>
                {regBusy ? "Registering..." : "Register Agent"}
              </Button>
            </div>
          </form>
        </Surface>
      )}

      {/* Agent Roster Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {state.agents.map((a) => {
          const selected = a.id === state.selectedAgentId;
          return (
            <button
              key={a.id}
              type="button"
              onClick={() =>
                dispatch({
                  type: "NAVIGATE",
                  section: "agents",
                  agentId: a.id,
                })
              }
              className={`text-left rounded-lg border p-3.5 transition-colors cursor-pointer ${
                selected
                  ? "bg-[#14161D] border-[#8B5CF6] shadow-xs"
                  : "bg-[#0E0F13] border-[#222530] hover:border-[#2F3342] hover:bg-[#14161D]/60"
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-[#F3F4F6] truncate">
                    {a.display_name}
                  </div>
                  <div className="text-[11px] font-mono text-[#A78BFA] truncate mt-0.5">
                    @{a.id} · {a.role}
                  </div>
                </div>
                <StatusBadge status={a.status} />
              </div>
              <p className="text-xs text-[#9CA3AF] line-clamp-1 mt-2">
                {a.description}
              </p>
            </button>
          );
        })}
      </div>

      {loading && !detail ? (
        <Surface className="p-8 text-center text-xs font-mono text-[#9CA3AF]">
          Hydrating agent operational telemetry...
        </Surface>
      ) : agent && detail ? (
        <div className="space-y-4">
          {/* Selected Agent Performance KPIs */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <MetricCard
              label="Recorded Attempts"
              value={perfMetrics.totalAttempts}
              subtext={`${perfMetrics.succeeded} completed cleanly`}
              accent="violet"
            />
            <MetricCard
              label="Attempt Pass Rate"
              value={
                perfMetrics.successRate !== null
                  ? `${perfMetrics.successRate}%`
                  : "—"
              }
              subtext={
                perfMetrics.totalAttempts > 0
                  ? "From SQLite task_attempts"
                  : "No runs recorded yet"
              }
              accent="emerald"
            />
            <MetricCard
              label="Avg Turns / Run"
              value={perfMetrics.avgTurns}
              subtext="Bounded reasoning loop"
              accent="default"
            />
            <MetricCard
              label="Recent Tool Calls"
              value={perfMetrics.toolCount}
              subtext={
                perfMetrics.toolCount > 0
                  ? `Avg ${perfMetrics.avgToolMs}ms execution`
                  : "Zero tool invocations"
              }
              accent="default"
            />
          </div>

          {/* Identity, Capabilities & Current Assignment */}
          <Surface className="p-4 grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-8 space-y-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <AgentsIcon className="w-4 h-4 text-[#A78BFA]" />
                <h2 className="text-base font-semibold text-[#F3F4F6]">
                  {agent.display_name}
                </h2>
                <StatusBadge status={agent.status} />
                <span className="text-xs font-mono text-[#6B7280]">
                  @{agent.id} · {agent.role}
                </span>
              </div>
              <p className="text-xs text-[#9CA3AF] leading-relaxed">
                {agent.description}
              </p>
              <div className="pt-1">
                <div className="text-[11px] font-mono uppercase tracking-wider text-[#6B7280] mb-1.5">
                  Enforced Least-Privilege Tool Allowlist (
                  {agent.allowed_tools.length})
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {agent.allowed_tools.map((tool) => (
                    <span
                      key={tool}
                      className="px-2 py-0.5 rounded-md bg-[#14161D] border border-[#222530] text-[11px] font-mono text-[#D1D5DB]"
                    >
                      {tool}
                    </span>
                  ))}
                </div>
              </div>
            </div>

            <div className="lg:col-span-4 rounded-lg border border-[#222530] bg-[#14161D] p-3.5 text-xs space-y-2">
              <div className="text-[10px] font-mono uppercase tracking-wider text-[#A78BFA]">
                Live Execution Binding
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#6B7280]">Assigned Task</span>
                {agent.current_task_id ? (
                  <button
                    type="button"
                    onClick={() =>
                      dispatch({
                        type: "NAVIGATE",
                        section: "tasks",
                        taskId: agent.current_task_id,
                      })
                    }
                    className="font-mono text-[#C4B5FD] hover:underline cursor-pointer"
                  >
                    {agent.current_task_id.slice(0, 16)}
                  </button>
                ) : (
                  <span className="font-mono text-[#9CA3AF]">Standby</span>
                )}
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#6B7280]">Provider / Model</span>
                <span className="font-mono text-[#F3F4F6] truncate">
                  {agent.current_provider
                    ? `${agent.current_provider}:${agent.current_model}`
                    : "Policy Dynamic"}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#6B7280]">Operation Started</span>
                <span className="font-mono text-[#9CA3AF] tabular-nums">
                  {formatRelativeTime(agent.started_operation_at)}
                </span>
              </div>
              <div className="pt-2 border-t border-[#222530]">
                <span className="text-[#6B7280] block mb-0.5">
                  Current Operation
                </span>
                <span className="text-[#D1D5DB] font-mono text-[11px] break-words">
                  {agent.current_operation ||
                    "Standing by for orchestrator dispatch"}
                </span>
              </div>
            </div>
          </Surface>

          {/* Tool Activity + Inter-Agent Handoffs */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Surface className="overflow-hidden">
              <SurfaceHeader
                title={`Recent Tool Activity (${detail.recent_tools.length})`}
                subtitle="Sandboxed workspace tool invocations with redacted arguments"
              />
              <div className="max-h-96 overflow-y-auto divide-y divide-[#222530]/70">
                {detail.recent_tools.length === 0 ? (
                  <EmptyState
                    title="No Tool Invocations Recorded"
                    description={`Workspace tool executions by ${agent.display_name} will appear here with exit status and duration.`}
                  />
                ) : (
                  detail.recent_tools.map((t) => (
                    <ToolCallRow key={t.id} tool={t} />
                  ))
                )}
              </div>
            </Surface>

            <Surface className="overflow-hidden">
              <SurfaceHeader
                title={`Inter-Agent Handoffs (${detail.recent_messages.length})`}
                subtitle="Structured protocol handoffs across bounded revision cycles"
              />
              <div className="max-h-96 overflow-y-auto divide-y divide-[#222530]/70">
                {detail.recent_messages.length === 0 ? (
                  <EmptyState
                    title="No Handoffs Recorded"
                    description="Structured BUILDER <-> REVIEWER protocol messages appear here during task collaboration."
                  />
                ) : (
                  detail.recent_messages.map((m) => (
                    <div
                      key={m.id}
                      className="p-3.5 text-xs space-y-1.5 hover:bg-[#14161D]/60"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                        <span className="text-[#C4B5FD]">
                          @{m.from_agent_id} &rarr; @{m.to_agent_id} ·{" "}
                          <span className="text-[#9CA3AF]">
                            {m.message_type}
                          </span>{" "}
                          · rev {m.revision_number}
                        </span>
                        <span className="text-[#6B7280] tabular-nums">
                          {formatTimestamp(m.created_at)}
                        </span>
                      </div>
                      <p className="text-[#D1D5DB] leading-relaxed">
                        {m.summary}
                      </p>
                    </div>
                  ))
                )}
              </div>
            </Surface>
          </div>

          {/* Historical Attempt Execution Table */}
          <Surface className="overflow-hidden">
            <SurfaceHeader
              title={`Attempt Execution History (${detail.execution_history.length})`}
              subtitle="Complete audit trail of dispatched runs for this agent"
            />
            {detail.execution_history.length === 0 ? (
              <EmptyState
                title="No Historical Attempts"
                description="Assign a task targeting this agent to record execution attempts."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#14161D] text-[#6B7280] font-mono text-[11px] uppercase tracking-wider border-b border-[#222530]">
                    <tr>
                      <th className="px-4 py-2.5">Attempt</th>
                      <th className="px-4 py-2.5">Task</th>
                      <th className="px-4 py-2.5">Phase · Rev</th>
                      <th className="px-4 py-2.5">Provider:Model</th>
                      <th className="px-4 py-2.5">Turns</th>
                      <th className="px-4 py-2.5">Status</th>
                      <th className="px-4 py-2.5">Decision Summary</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#222530]/70">
                    {detail.execution_history.map((att) => (
                      <tr
                        key={att.id}
                        className="hover:bg-[#14161D]/70 transition-colors"
                      >
                        <td className="px-4 py-2.5 font-mono text-[#9CA3AF]">
                          {att.id.slice(0, 12)}
                        </td>
                        <td className="px-4 py-2.5 font-mono">
                          <button
                            type="button"
                            onClick={() =>
                              dispatch({
                                type: "NAVIGATE",
                                section: "tasks",
                                taskId: att.task_id,
                              })
                            }
                            className="text-[#C4B5FD] hover:underline cursor-pointer"
                          >
                            {att.task_id.slice(0, 12)}
                          </button>
                        </td>
                        <td className="px-4 py-2.5 font-mono text-[#D1D5DB]">
                          {att.phase} · r{att.revision_number}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-[#D1D5DB]">
                          {att.provider}:{att.model_name}
                        </td>
                        <td className="px-4 py-2.5 font-mono tabular-nums text-[#9CA3AF]">
                          {att.turn_count}
                        </td>
                        <td className="px-4 py-2.5">
                          <StatusBadge status={att.status} />
                        </td>
                        <td className="px-4 py-2.5 text-[#D1D5DB] max-w-md truncate">
                          {att.error_message || att.decision_summary || "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Surface>
        </div>
      ) : null}
    </div>
  );
}
