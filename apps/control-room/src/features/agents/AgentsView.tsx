import { useEffect, useState } from "react";
import {
  StatusBadge,
  formatRelativeTime,
  formatTimestamp,
} from "../../components/StatusBadge";
import { apiClient } from "../../services/apiClient";
import { useControlRoom } from "../../stores/controlRoomStore";
import type { AgentDetail } from "../../types/api";

export function AgentsView() {
  const { state, dispatch } = useControlRoom();
  const [detail, setDetail] = useState<AgentDetail | null>(null);
  const [loading, setLoading] = useState(false);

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

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-lg font-semibold tracking-tight">
          Agent Monitoring &amp; Inspection
        </h1>
        <p className="text-xs text-[#9BA4B4]">
          Dedicated operational telemetry, tool execution audit, inter-agent communications, and history per agent
        </p>
      </div>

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
