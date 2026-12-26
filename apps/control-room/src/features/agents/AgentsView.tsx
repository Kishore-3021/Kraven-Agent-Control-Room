import { useEffect, useState, type FormEvent } from "react";
import {
  StatusBadge,
  formatRelativeTime,
  formatTimestamp,
} from "../../components/StatusBadge";
import { apiClient } from "../../services/apiClient";
import { useControlRoom } from "../../stores/controlRoomStore";
import type { AgentDetail, RegisterAgentInput } from "../../types/api";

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
      setRegError(err instanceof Error ? err.message : "Failed registering agent");
    } finally {
      setRegBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight">
            Agent Monitoring &amp; Extensible Registry
          </h1>
          <p className="text-xs text-[#9BA4B4]">
            Dedicated operational telemetry, tool execution audit, inter-agent communications, and specialist agent registration
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowRegister((v) => !v)}
          className="px-3 py-1.5 rounded border border-[#2E3644] bg-[#171B22] text-xs font-medium text-[#E6EAF0] hover:border-[#38BDF8] cursor-pointer"
        >
          {showRegister ? "Close Form" : "+ Register Specialist Agent"}
        </button>
      </div>

      {showRegister && (
        <form
          onSubmit={handleRegisterAgent}
          className="rounded-md border border-[#2E3644] bg-[#111419] p-4 space-y-3 text-xs"
        >
          <div className="font-mono uppercase tracking-wider text-[#38BDF8]">
            Register New Specialist Agent (Least-Privilege Enforced)
          </div>
          {regError && (
            <div className="rounded border border-[#EF4444]/40 bg-[#EF4444]/10 p-2.5 text-[#FCA5A5]">
              {regError}
            </div>
          )}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-[#9BA4B4] mb-1">
                Agent ID (slug)
              </label>
              <input
                type="text"
                value={regId}
                onChange={(e) => setRegId(e.target.value)}
                placeholder="e.g., security-auditor"
                className="w-full rounded border border-[#232933] bg-[#0B0D10] px-2.5 py-1.5 font-mono"
                required
              />
            </div>
            <div>
              <label className="block text-[#9BA4B4] mb-1">
                Specialist Role
              </label>
              <select
                value={regRole}
                onChange={(e) =>
                  setRegRole(e.target.value as RegisterAgentInput["role"])
                }
                className="w-full rounded border border-[#232933] bg-[#0B0D10] px-2.5 py-1.5"
              >
                <option value="SECURITY_AUDITOR">
                  SECURITY_AUDITOR (Read-Only + Tests)
                </option>
                <option value="ARCHITECT">ARCHITECT (Read-Only + Tests)</option>
                <option value="QA_ENGINEER">
                  QA_ENGINEER (Read-Only + Tests)
                </option>
                <option value="REVIEWER">REVIEWER (Read-Only + Tests)</option>
                <option value="BUILDER">
                  BUILDER (Isolated Worktree Write + Tests)
                </option>
              </select>
            </div>
            <div>
              <label className="block text-[#9BA4B4] mb-1">Display Name</label>
              <input
                type="text"
                value={regName}
                onChange={(e) => setRegName(e.target.value)}
                placeholder="e.g., Security Auditor"
                className="w-full rounded border border-[#232933] bg-[#0B0D10] px-2.5 py-1.5"
                required
              />
            </div>
          </div>
          <div>
            <label className="block text-[#9BA4B4] mb-1">
              Role Description &amp; Mandate
            </label>
            <input
              type="text"
              value={regDesc}
              onChange={(e) => setRegDesc(e.target.value)}
              placeholder="Audits changes for injection flaws, path traversal, secret exposure, and unsafe dependencies."
              className="w-full rounded border border-[#232933] bg-[#0B0D10] px-2.5 py-1.5"
              required
            />
          </div>
          <div className="flex items-center justify-between pt-1">
            <span className="font-mono text-[11px] text-[#667085]">
              Assigned Tools:{" "}
              {(regRole === "BUILDER"
                ? BUILDER_TOOL_PRESET
                : READONLY_TOOL_PRESET
              ).join(", ")}
            </span>
            <button
              type="submit"
              disabled={regBusy}
              className="px-3.5 py-1.5 rounded bg-[#38BDF8] text-[#0B0D10] font-semibold cursor-pointer"
            >
              {regBusy ? "Registering..." : "Register Agent"}
            </button>
          </div>
        </form>
      )}

      {/* Agent Selector Tabs */}
      <div className="flex flex-wrap gap-2">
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
              className={`px-3.5 py-2 rounded border text-xs flex items-center gap-2.5 cursor-pointer ${
                selected
                  ? "bg-[#171B22] border-[#38BDF8] text-[#E6EAF0]"
                  : "bg-[#111419] border-[#232933] text-[#9BA4B4] hover:text-[#E6EAF0]"
              }`}
            >
              <span className="font-semibold">{a.display_name}</span>
              <span className="font-mono text-[10px] text-[#667085]">
                ({a.role})
              </span>
              <StatusBadge status={a.status} />
            </button>
          );
        })}
      </div>

      {loading && !detail ? (
        <div className="rounded border border-[#232933] bg-[#111419] p-6 text-xs text-[#9BA4B4]">
          Loading agent operational state...
        </div>
      ) : agent && detail ? (
        <div className="space-y-4">
          {/* Identity & Live Execution Card */}
          <div className="rounded-md border border-[#232933] bg-[#111419] p-4 grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="lg:col-span-2 space-y-2">
              <div className="flex items-center gap-3">
                <h2 className="text-base font-semibold">{agent.display_name}</h2>
                <StatusBadge status={agent.status} />
                <span className="text-xs font-mono text-[#667085]">
                  id: {agent.id} · role: {agent.role}
                </span>
              </div>
              <p className="text-xs text-[#9BA4B4]">{agent.description}</p>
              <div className="pt-2">
                <div className="text-[11px] font-mono uppercase text-[#667085] mb-1">
                  Permitted Tool Capabilities
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {agent.allowed_tools.map((tool) => (
                    <span
                      key={tool}
                      className="px-2 py-0.5 rounded bg-[#171B22] border border-[#232933] text-[11px] font-mono text-[#CBD5E1]"
                    >
                      {tool}
                    </span>
                  ))}
                </div>
              </div>
            </div>

            <div className="rounded border border-[#232933] bg-[#171B22] p-3 text-xs space-y-2">
              <div className="flex justify-between">
                <span className="text-[#667085]">Current Task:</span>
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
                    className="font-mono text-[#38BDF8] hover:underline cursor-pointer"
                  >
                    {agent.current_task_id.slice(0, 16)}
                  </button>
                ) : (
                  <span className="font-mono text-[#9BA4B4]">Idle</span>
                )}
              </div>
              <div className="flex justify-between">
                <span className="text-[#667085]">Provider / Model:</span>
                <span className="font-mono text-[#E6EAF0]">
                  {agent.current_provider
                    ? `${agent.current_provider}:${agent.current_model}`
                    : "—"}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#667085]">Active Since:</span>
                <span className="font-mono text-[#9BA4B4]">
                  {formatRelativeTime(agent.started_operation_at)}
                </span>
              </div>
              <div className="pt-1 border-t border-[#232933]">
                <span className="text-[#667085] block mb-0.5">
                  Current Operation:
                </span>
                <span className="text-[#E6EAF0] font-mono text-[11px]">
                  {agent.current_operation || "Standing by for orchestrator dispatch"}
                </span>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Tool Activity Log */}
            <div className="rounded-md border border-[#232933] bg-[#111419] overflow-hidden">
              <div className="px-4 py-2.5 border-b border-[#232933] text-xs font-mono uppercase tracking-wider text-[#9BA4B4]">
                Recent Tool Activity ({detail.recent_tools.length})
              </div>
              <div className="max-h-80 overflow-y-auto divide-y divide-[#232933]/70">
                {detail.recent_tools.length === 0 ? (
                  <div className="p-4 text-xs text-[#667085]">
                    No tool calls executed by {agent.display_name} yet.
                  </div>
                ) : (
                  detail.recent_tools.map((t) => (
                    <div key={t.id} className="p-3 text-xs space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-mono font-semibold text-[#38BDF8]">
                          {t.tool_name}
                        </span>
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[11px] text-[#667085] tabular-nums">
                            {t.duration_ms}ms
                          </span>
                          <StatusBadge status={t.status} />
                        </div>
                      </div>
                      <div className="font-mono text-[11px] text-[#9BA4B4] truncate">
                        args: {JSON.stringify(t.arguments_redacted)}
                      </div>
                      {t.output_preview && (
                        <pre className="mt-1 p-2 rounded bg-[#0B0D10] border border-[#232933] text-[11px] font-mono text-[#CBD5E1] overflow-x-auto max-h-24">
                          {t.output_preview}
                        </pre>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Inter-Agent Messages */}
            <div className="rounded-md border border-[#232933] bg-[#111419] overflow-hidden">
              <div className="px-4 py-2.5 border-b border-[#232933] text-xs font-mono uppercase tracking-wider text-[#9BA4B4]">
                Inter-Agent Communications ({detail.recent_messages.length})
              </div>
              <div className="max-h-80 overflow-y-auto divide-y divide-[#232933]/70">
                {detail.recent_messages.length === 0 ? (
                  <div className="p-4 text-xs text-[#667085]">
                    No structured handoffs recorded yet.
                  </div>
                ) : (
                  detail.recent_messages.map((m) => (
                    <div key={m.id} className="p-3 text-xs space-y-1">
                      <div className="flex items-center justify-between font-mono text-[11px]">
                        <span className="text-[#C4B5FD]">
                          {m.from_agent_id.toUpperCase()} &rarr;{" "}
                          {m.to_agent_id.toUpperCase()} · rev {m.revision_number}
                        </span>
                        <span className="text-[#667085]">
                          {formatTimestamp(m.created_at)}
                        </span>
                      </div>
                      <div className="text-[#E6EAF0]">{m.summary}</div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>

          {/* Execution History & Recent Errors */}
          <div className="rounded-md border border-[#232933] bg-[#111419] overflow-hidden">
            <div className="px-4 py-2.5 border-b border-[#232933] text-xs font-mono uppercase tracking-wider text-[#9BA4B4]">
              Attempt Execution History ({detail.execution_history.length})
            </div>
            {detail.execution_history.length === 0 ? (
              <div className="p-4 text-xs text-[#667085]">
                No historical attempts recorded.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#141820] text-[#667085] font-mono text-[11px]">
                    <tr>
                      <th className="px-3 py-2">Attempt</th>
                      <th className="px-3 py-2">Task</th>
                      <th className="px-3 py-2">Phase / Rev</th>
                      <th className="px-3 py-2">Provider / Model</th>
                      <th className="px-3 py-2">Turns</th>
                      <th className="px-3 py-2">Status</th>
                      <th className="px-3 py-2">Summary</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#232933]/70">
                    {detail.execution_history.map((att) => (
                      <tr key={att.id} className="hover:bg-[#171B22]">
                        <td className="px-3 py-2 font-mono text-[#9BA4B4]">
                          {att.id.slice(0, 12)}
                        </td>
                        <td className="px-3 py-2 font-mono">
                          <button
                            type="button"
                            onClick={() =>
                              dispatch({
                                type: "NAVIGATE",
                                section: "tasks",
                                taskId: att.task_id,
                              })
                            }
                            className="text-[#38BDF8] hover:underline cursor-pointer"
                          >
                            {att.task_id.slice(0, 12)}
                          </button>
                        </td>
                        <td className="px-3 py-2 font-mono">
                          {att.phase} · r{att.revision_number}
                        </td>
                        <td className="px-3 py-2 font-mono">
                          {att.provider}:{att.model_name}
                        </td>
                        <td className="px-3 py-2 font-mono tabular-nums">
                          {att.turn_count}
                        </td>
                        <td className="px-3 py-2">
                          <StatusBadge status={att.status} />
                        </td>
                        <td className="px-3 py-2 text-[#CBD5E1] max-w-md truncate">
                          {att.error_message || att.decision_summary || "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
