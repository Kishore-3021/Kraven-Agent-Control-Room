import { useState, type ReactNode } from "react";
import { CreateTaskModal } from "../components/CreateTaskModal";
import { StatusBadge } from "../components/StatusBadge";
import { apiClient } from "../services/apiClient";
import { useControlRoom } from "../stores/controlRoomStore";
import type { NavigationSection } from "../types/api";

const NAV_ITEMS: Array<{ id: NavigationSection; label: string; code: string }> = [
  { id: "overview", label: "Overview", code: "01" },
  { id: "agents", label: "Agents", code: "02" },
  { id: "tasks", label: "Tasks", code: "03" },
  { id: "activity", label: "Activity", code: "04" },
  { id: "models", label: "Models", code: "05" },
  { id: "memory", label: "Memory", code: "06" },
  { id: "analytics", label: "Analytics", code: "07" },
  { id: "approvals", label: "Approvals", code: "08" },
  { id: "settings", label: "Settings", code: "09" },
];

export function AppShell({ children }: { children: ReactNode }) {
  const { state, connectionState, dispatch, refreshAll } = useControlRoom();
  const [stopping, setStopping] = useState(false);

  const pendingApprovals = state.approvals.filter(
    (a) => a.status === "pending"
  ).length;
  const runningTasks = state.overview?.task_counts.running ?? 0;
  const health = state.overview?.system_health;

  const handleEmergencyStop = async () => {
    setStopping(true);
    try {
      await apiClient.emergencyStop();
      await refreshAll();
    } finally {
      setStopping(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0B0D10] text-[#E6EAF0] flex flex-col md:flex-row">
      {/* Left Navigation Rail */}
      <aside className="w-full md:w-60 shrink-0 border-b md:border-b-0 md:border-r border-[#232933] bg-[#111419] flex flex-col justify-between">
        <div>
          <div className="px-4 py-4 border-b border-[#232933]">
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-[#38BDF8]" />
              <span className="text-xs font-mono uppercase tracking-widest text-[#38BDF8]">
                Control Room
              </span>
            </div>
            <div className="text-sm font-semibold text-[#E6EAF0] mt-1">
              Hybrid Agent Platform
            </div>
            <div className="text-[11px] font-mono text-[#667085] mt-0.5">
              Rust Plane · Python Runtime
            </div>
          </div>

          <nav aria-label="Main Navigation" className="p-2.5 space-y-0.5">
            {NAV_ITEMS.map((item) => {
              const active = state.activeSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() =>
                    dispatch({ type: "NAVIGATE", section: item.id })
                  }
                  className={`w-full flex items-center justify-between px-3 py-2 rounded text-xs font-medium transition-colors cursor-pointer ${
                    active
                      ? "bg-[#1F242D] text-[#E6EAF0] border border-[#2E3644]"
                      : "text-[#9BA4B4] hover:text-[#E6EAF0] hover:bg-[#171B22] border border-transparent"
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <span className="text-[10px] font-mono text-[#667085]">
                      {item.code}
                    </span>
                    <span>{item.label}</span>
                  </span>

                  {item.id === "approvals" && pendingApprovals > 0 && (
                    <span className="px-1.5 py-0.5 text-[10px] font-mono rounded bg-[#F59E0B]/20 text-[#FBBF24] border border-[#F59E0B]/40 tabular-nums">
                      {pendingApprovals}
                    </span>
                  )}
                  {item.id === "tasks" && runningTasks > 0 && (
                    <span className="px-1.5 py-0.5 text-[10px] font-mono rounded bg-[#38BDF8]/15 text-[#38BDF8] tabular-nums">
                      {runningTasks}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Bottom Hardware & Telemetry Summary */}
        <div className="hidden md:block p-3.5 border-t border-[#232933] text-[11px] space-y-2 bg-[#0E1116]">
          <div className="flex items-center justify-between text-[#9BA4B4]">
            <span>Event Stream</span>
            <StatusBadge status={connectionState} />
          </div>
          <div className="flex items-center justify-between font-mono text-[#667085] tabular-nums">
            <span>Ledger Cursor</span>
            <span>seq #{state.latestEventSeq}</span>
          </div>
          {health && (
            <div className="pt-1.5 border-t border-[#232933]/70 space-y-1 font-mono text-[#667085] tabular-nums">
              <div className="flex justify-between">
                <span>Host CPU</span>
                <span className="text-[#9BA4B4]">
                  {health.host_resources.cpu_usage_percent.toFixed(1)}%
                </span>
              </div>
              <div className="flex justify-between">
                <span>Host RAM</span>
                <span className="text-[#9BA4B4]">
                  {(health.host_resources.memory_used_mb / 1024).toFixed(1)} /{" "}
                  {(health.host_resources.memory_total_mb / 1024).toFixed(0)} GB
                </span>
              </div>
            </div>
          )}
        </div>
      </aside>

      {/* Main Content Workspace */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Operational Status Header */}
        <header className="border-b border-[#232933] bg-[#111419] px-5 py-2.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <div className="flex items-center gap-1.5">
              <span className="text-[#667085]">Control Plane:</span>
              <StatusBadge
                status={
                  state.backendError
                    ? "offline"
                    : health?.database.status || "connecting"
                }
              />
            </div>
            <div className="flex items-center gap-1.5">
              <span className="text-[#667085]">Runtime:</span>
              <StatusBadge
                status={health?.agent_runtime.status || "unknown"}
              />
            </div>
            <div className="flex items-center gap-1.5">
              <span className="text-[#667085]">Ollama:</span>
              <StatusBadge
                status={health?.providers.ollama.status || "unknown"}
              />
            </div>
            <div className="flex items-center gap-1.5">
              <span className="text-[#667085]">Gemini:</span>
              <StatusBadge
                status={
                  health?.providers.gemini.configured
                    ? health.providers.gemini.status
                    : "unconfigured"
                }
              />
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() =>
                dispatch({ type: "SET_CREATE_TASK_OPEN", open: true })
              }
              className="px-3 py-1.5 rounded bg-[#38BDF8] text-[#0B0D10] font-semibold text-xs hover:bg-[#7DD3FC] transition-colors cursor-pointer"
            >
              + Assign Task
            </button>
            <button
              type="button"
              disabled={stopping}
              onClick={handleEmergencyStop}
              className="px-3 py-1.5 rounded border border-[#EF4444]/50 bg-[#EF4444]/10 text-[#F87171] hover:bg-[#EF4444]/20 text-xs font-mono uppercase tracking-wider transition-colors cursor-pointer disabled:opacity-40"
            >
              {stopping ? "Stopping..." : "Emergency Stop"}
            </button>
          </div>
        </header>

        {state.backendError && (
          <div className="bg-[#EF4444]/12 border-b border-[#EF4444]/35 px-5 py-2.5 flex items-center justify-between text-xs text-[#FCA5A5]">
            <span>
              Rust Control Plane Unreachable ({state.backendError}). Start{" "}
              <code className="font-mono">cargo run</code> in{" "}
              <code className="font-mono">services/control-plane</code>.
            </span>
            <button
              type="button"
              onClick={() => void refreshAll()}
              className="px-2.5 py-1 rounded border border-[#EF4444]/40 hover:bg-[#EF4444]/20 font-mono"
            >
              Retry
            </button>
          </div>
        )}

        <main className="flex-1 p-5 overflow-y-auto">{children}</main>
      </div>

      <CreateTaskModal />
    </div>
  );
}
