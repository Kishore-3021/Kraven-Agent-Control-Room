import { motion } from "framer-motion";
import {
  StatusBadge,
  formatBytes,
  formatTimestamp,
} from "../../components/StatusBadge";
import { useControlRoom } from "../../stores/controlRoomStore";

export function OverviewView() {
  const { state, dispatch } = useControlRoom();
  const overview = state.overview;
  const counts = overview?.task_counts;
  const health = overview?.system_health;

  const statCards = [
    { label: "Queued Tasks", value: counts?.queued ?? 0, tone: "text-[#E6EAF0]" },
    { label: "Running Tasks", value: counts?.running ?? 0, tone: "text-[#38BDF8]" },
    {
      label: "Pending Approvals",
      value: overview?.pending_approvals_count ?? 0,
      tone: "text-[#FBBF24]",
    },
    { label: "Completed", value: counts?.completed ?? 0, tone: "text-[#34D399]" },
    { label: "Failed", value: counts?.failed ?? 0, tone: "text-[#F87171]" },
  ];

  const recentEvents = [...state.events].reverse().slice(0, 18);

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold tracking-tight">
            Operations Overview
          </h1>
          <p className="text-xs text-[#9BA4B4]">
            Live authoritative telemetry from Rust Control Plane &amp; Python Agent Runtime
          </p>
        </div>
        {overview && (
          <div className="text-xs font-mono text-[#9BA4B4] bg-[#111419] border border-[#232933] rounded px-3 py-1.5">
            Routing Mode:{" "}
            <span className="text-[#38BDF8]">
              {overview.routing_summary.default_mode}
            </span>{" "}
            · Local VRAM Concurrency:{" "}
            <span className="text-[#E6EAF0]">
              {overview.routing_summary.ollama_max_concurrent_requests}
            </span>
          </div>
        )}
      </div>

      {/* Key Operational Counters */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        {statCards.map((card) => (
          <div
            key={card.label}
            className="rounded-md border border-[#232933] bg-[#111419] p-3.5"
          >
            <div className="text-[11px] uppercase tracking-wider text-[#667085] font-mono">
              {card.label}
            </div>
            <div
              className={`text-2xl font-semibold mt-1 tabular-nums font-mono ${card.tone}`}
            >
              {card.value}
            </div>
          </div>
        ))}
      </div>

      {/* Active Agents + Provider & Host Telemetry */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 rounded-md border border-[#232933] bg-[#111419] p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-mono uppercase tracking-wider text-[#9BA4B4]">
              Registered Agents
            </h2>
            <button
              type="button"
              onClick={() => dispatch({ type: "NAVIGATE", section: "agents" })}
              className="text-xs text-[#38BDF8] hover:underline cursor-pointer"
            >
              Inspect Agents &rarr;
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {state.agents.map((agent) => (
              <motion.div
                key={agent.id}
                layout
                onClick={() =>
                  dispatch({
                    type: "NAVIGATE",
                    section: "agents",
                    agentId: agent.id,
                  })
                }
                className="rounded border border-[#232933] bg-[#171B22] p-3.5 hover:border-[#2E3644] transition-colors cursor-pointer"
              >
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-sm font-semibold text-[#E6EAF0]">
                      {agent.display_name}
                    </div>
                    <div className="text-[11px] font-mono text-[#667085]">
                      role: {agent.role}
                    </div>
                  </div>
                  <StatusBadge status={agent.status} />
                </div>

                <div className="mt-3 pt-2.5 border-t border-[#232933] space-y-1.5 text-xs">
                  <div className="flex justify-between">
                    <span className="text-[#667085]">Model:</span>
                    <span className="font-mono text-[#E6EAF0]">
                      {agent.current_provider && agent.current_model
                        ? `${agent.current_provider}:${agent.current_model}`
                        : "Standby"}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#667085]">Task:</span>
                    <span className="font-mono text-[#9BA4B4]">
                      {agent.current_task_id
                        ? agent.current_task_id.slice(0, 14)
                        : "None"}
                    </span>
                  </div>
                  <div className="text-[#9BA4B4] truncate pt-0.5">
                    {agent.current_operation || agent.description}
                  </div>
                </div>
              </motion.div>
            ))}
          </div>
        </div>

        {/* Provider & Hardware Panel */}
        <div className="rounded-md border border-[#232933] bg-[#111419] p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-mono uppercase tracking-wider text-[#9BA4B4]">
              AI Providers &amp; Hardware
            </h2>
            <button
              type="button"
              onClick={() => dispatch({ type: "NAVIGATE", section: "models" })}
              className="text-xs text-[#38BDF8] hover:underline cursor-pointer"
            >
              Configure &rarr;
            </button>
          </div>

          {health ? (
            <div className="space-y-2.5 text-xs">
              <div className="rounded border border-[#232933] bg-[#171B22] p-2.5">
                <div className="flex items-center justify-between">
                  <span className="font-medium">Local Ollama</span>
                  <StatusBadge status={health.providers.ollama.status} />
                </div>
                <div className="text-[11px] font-mono text-[#9BA4B4] mt-1">
                  {health.providers.ollama.available_models.length} local models
                  discovered · Default:{" "}
                  {health.providers.ollama.default_builder_model}
                </div>
                {health.providers.ollama.loaded_models.length > 0 && (
                  <div className="text-[11px] font-mono text-[#34D399] mt-1">
                    VRAM Resident:{" "}
                    {health.providers.ollama.loaded_models
                      .map(
                        (m) =>
                          `${m.name} (${formatBytes(m.size_vram_bytes)})`
                      )
                      .join(", ")}
                  </div>
                )}
              </div>

              <div className="rounded border border-[#232933] bg-[#171B22] p-2.5">
                <div className="flex items-center justify-between">
                  <span className="font-medium">Google Gemini API</span>
                  <StatusBadge
                    status={
                      health.providers.gemini.configured
                        ? health.providers.gemini.status
                        : "unconfigured"
                    }
                  />
                </div>
                <div className="text-[11px] font-mono text-[#9BA4B4] mt-1">
                  {health.providers.gemini.configured
                    ? `Server key active · Reviewer: ${health.providers.gemini.default_reviewer_model}`
                    : "GEMINI_API_KEY unset (running local-first)"}
                </div>
              </div>

              <div className="rounded border border-[#232933] bg-[#171B22] p-2.5 space-y-1.5">
                <div className="flex justify-between text-[11px] font-mono">
                  <span className="text-[#9BA4B4]">System Memory</span>
                  <span className="tabular-nums">
                    {health.host_resources.memory_used_mb} /{" "}
                    {health.host_resources.memory_total_mb} MB (
                    {health.host_resources.memory_usage_percent}%)
                  </span>
                </div>
                <div className="w-full h-1.5 rounded bg-[#0B0D10] overflow-hidden">
                  <div
                    className="h-full bg-[#38BDF8]"
                    style={{
                      width: `${Math.min(
                        100,
                        health.host_resources.memory_usage_percent
                      )}%`,
                    }}
                  />
                </div>
              </div>
            </div>
          ) : (
            <div className="text-xs text-[#667085]">
              Loading system telemetry...
            </div>
          )}
        </div>
      </div>

      {/* Chronological Live Event Stream */}
      <div className="rounded-md border border-[#232933] bg-[#111419] overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 border-b border-[#232933]">
          <h2 className="text-xs font-mono uppercase tracking-wider text-[#9BA4B4]">
            Live Execution Feed
          </h2>
          <button
            type="button"
            onClick={() => dispatch({ type: "NAVIGATE", section: "activity" })}
            className="text-xs text-[#38BDF8] hover:underline cursor-pointer"
          >
            Full Timeline &amp; Filters &rarr;
          </button>
        </div>

        {recentEvents.length === 0 ? (
          <div className="p-6 text-center text-xs text-[#667085]">
            No execution events recorded yet. Submit a task to watch live agent orchestration.
          </div>
        ) : (
          <div className="divide-y divide-[#232933]/70">
            {recentEvents.map((evt) => (
              <div
                key={evt.seq}
                className="px-4 py-2.5 flex items-start gap-3 text-xs hover:bg-[#171B22]"
              >
                <span className="font-mono text-[11px] text-[#667085] tabular-nums shrink-0 w-16">
                  #{evt.seq}
                </span>
                <span className="font-mono text-[11px] text-[#9BA4B4] tabular-nums shrink-0 w-20">
                  {formatTimestamp(evt.timestamp)}
                </span>
                <StatusBadge status={evt.severity} className="shrink-0" />
                <span className="font-mono text-[11px] text-[#38BDF8] shrink-0 w-44 truncate">
                  {evt.event_type}
                </span>
                <span className="text-[#E6EAF0] flex-1">{evt.summary}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
