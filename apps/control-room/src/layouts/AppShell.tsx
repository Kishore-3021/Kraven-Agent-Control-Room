import { useEffect, useState, type ComponentType, type ReactNode, type SVGProps } from "react";
import { CreateTaskModal } from "../components/CreateTaskModal";
import { StatusBadge } from "../components/StatusBadge";
import {
  ActivityIcon,
  AgentsIcon,
  AnalyticsIcon,
  ApprovalsIcon,
  CloseIcon,
  KravenMark,
  MemoryIcon,
  MenuIcon,
  ModelsIcon,
  OverviewIcon,
  PlusIcon,
  SettingsIcon,
  StopOctagonIcon,
  TasksIcon,
} from "../components/ui/Icons";
import { Button } from "../components/ui/Primitives";
import { apiClient } from "../services/apiClient";
import { useControlRoom } from "../stores/controlRoomStore";
import type { NavigationSection } from "../types/api";

const NAV_ITEMS: Array<{
  id: NavigationSection;
  label: string;
  code: string;
  Icon: ComponentType<SVGProps<SVGSVGElement>>;
}> = [
  { id: "overview", label: "Overview", code: "01", Icon: OverviewIcon },
  { id: "agents", label: "Agents", code: "02", Icon: AgentsIcon },
  { id: "tasks", label: "Tasks", code: "03", Icon: TasksIcon },
  { id: "activity", label: "Activity", code: "04", Icon: ActivityIcon },
  { id: "models", label: "Models", code: "05", Icon: ModelsIcon },
  { id: "memory", label: "Memory", code: "06", Icon: MemoryIcon },
  { id: "analytics", label: "Analytics", code: "07", Icon: AnalyticsIcon },
  { id: "approvals", label: "Approvals", code: "08", Icon: ApprovalsIcon },
  { id: "settings", label: "Settings", code: "09", Icon: SettingsIcon },
];

export function AppShell({ children }: { children: ReactNode }) {
  const { state, connectionState, dispatch, refreshAll } = useControlRoom();
  const [stopping, setStopping] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const pendingApprovals = state.approvals.filter(
    (a) => a.status === "pending"
  ).length;
  const runningTasks = state.overview?.task_counts.running ?? 0;
  const health = state.overview?.system_health;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        const idx = Number(e.key) - 1;
        if (idx >= 0 && idx < NAV_ITEMS.length) {
          e.preventDefault();
          dispatch({ type: "NAVIGATE", section: NAV_ITEMS[idx].id });
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [dispatch]);

  const handleEmergencyStop = async () => {
    if (!confirmStop) {
      setConfirmStop(true);
      return;
    }
    setStopping(true);
    try {
      await apiClient.emergencyStop();
      setConfirmStop(false);
      await refreshAll();
    } finally {
      setStopping(false);
    }
  };

  const handleNavSelect = (section: NavigationSection) => {
    dispatch({ type: "NAVIGATE", section });
    setMobileMenuOpen(false);
  };

  const renderNavButtons = () =>
    NAV_ITEMS.map((item) => {
      const active = state.activeSection === item.id;
      const Icon = item.Icon;
      return (
        <button
          key={item.id}
          type="button"
          onClick={() => handleNavSelect(item.id)}
          aria-current={active ? "page" : undefined}
          className={`group relative w-full flex items-center justify-between px-3 py-2 rounded-md text-xs font-medium transition-colors cursor-pointer ${
            active
              ? "bg-[#14161D] text-[#F3F4F6] border border-[#2F3342]"
              : "text-[#9CA3AF] hover:text-[#F3F4F6] hover:bg-[#14161D]/60 border border-transparent"
          }`}
        >
          {active && (
            <span
              aria-hidden="true"
              className="absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-r bg-[#8B5CF6]"
            />
          )}
          <span className="flex items-center gap-2.5 min-w-0">
            <Icon
              className={`w-3.5 h-3.5 ${
                active
                  ? "text-[#A78BFA]"
                  : "text-[#6B7280] group-hover:text-[#9CA3AF]"
              }`}
            />
            <span className="text-[10px] font-mono text-[#6B7280] tabular-nums">
              {item.code}
            </span>
            <span className="truncate">{item.label}</span>
          </span>

          {item.id === "approvals" && pendingApprovals > 0 && (
            <span className="px-1.5 py-0.5 text-[10px] font-mono rounded bg-[#F59E0B]/16 text-[#FBBF24] border border-[#F59E0B]/40 tabular-nums">
              {pendingApprovals}
            </span>
          )}
          {item.id === "tasks" && runningTasks > 0 && (
            <span className="px-1.5 py-0.5 text-[10px] font-mono rounded bg-[#8B5CF6]/20 text-[#C4B5FD] border border-[#8B5CF6]/40 tabular-nums">
              {runningTasks}
            </span>
          )}
        </button>
      );
    });

  return (
    <div className="min-h-screen bg-[#09090B] text-[#F3F4F6] flex flex-col lg:flex-row">
      {/* Desktop Sticky Left Navigation Rail (lg: >= 1024px) */}
      <aside className="hidden lg:flex lg:w-60 xl:w-64 shrink-0 border-r border-[#222530] bg-[#0E0F13] flex-col justify-between lg:h-screen lg:sticky lg:top-0">
        <div className="overflow-y-auto">
          {/* Brand Header */}
          <div className="px-4 py-4 border-b border-[#222530] flex items-center gap-3">
            <KravenMark className="w-8 h-8" />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold tracking-wider text-[#F3F4F6]">
                  KRAVEN
                </span>
                <span className="px-1.5 py-0.2 rounded text-[9px] font-mono uppercase tracking-widest bg-[#8B5CF6]/16 text-[#C4B5FD] border border-[#8B5CF6]/35">
                  OPS
                </span>
              </div>
              <div className="text-[11px] font-mono text-[#6B7280] truncate mt-0.5">
                Rust Plane · Python Runtime
              </div>
            </div>
          </div>

          {/* Primary Navigation */}
          <nav aria-label="Main Navigation" className="p-2.5 space-y-0.5">
            {renderNavButtons()}
          </nav>
        </div>

        {/* Viewport-Pinned Telemetry Footer */}
        <div className="p-3.5 border-t border-[#222530] text-[11px] space-y-2.5 bg-[#0B0C0F]">
          <div className="flex items-center justify-between text-[#9CA3AF]">
            <span className="font-mono text-[10px] uppercase tracking-wider text-[#6B7280]">
              Event Stream
            </span>
            <StatusBadge status={connectionState} />
          </div>
          <div className="flex items-center justify-between font-mono text-[#6B7280] tabular-nums">
            <span>Ledger Cursor</span>
            <span className="text-[#D1D5DB]">seq #{state.latestEventSeq}</span>
          </div>
          {health && (
            <div className="pt-2 border-t border-[#222530]/80 space-y-1.5 font-mono text-[#6B7280] tabular-nums">
              <div className="flex justify-between">
                <span>Host CPU</span>
                <span className="text-[#D1D5DB]">
                  {health.host_resources.cpu_usage_percent.toFixed(1)}%
                </span>
              </div>
              <div className="flex justify-between">
                <span>Host RAM</span>
                <span className="text-[#D1D5DB]">
                  {(health.host_resources.memory_used_mb / 1024).toFixed(1)} /{" "}
                  {(health.host_resources.memory_total_mb / 1024).toFixed(0)} GB
                </span>
              </div>
            </div>
          )}
        </div>
      </aside>

      {/* Mobile & Tablet Slide-Over Drawer (< 1024px) */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/75 backdrop-blur-[1px]"
            onClick={() => setMobileMenuOpen(false)}
          />
          <div className="relative z-10 w-68 max-w-[82vw] bg-[#0E0F13] border-r border-[#2F3342] h-full flex flex-col justify-between">
            <div>
              <div className="px-4 py-3.5 border-b border-[#222530] flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <KravenMark className="w-7 h-7" />
                  <div>
                    <div className="text-xs font-semibold tracking-wider text-[#F3F4F6]">
                      KRAVEN
                    </div>
                    <div className="text-[10px] font-mono text-[#6B7280]">
                      Agent Control Room
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  aria-label="Close navigation menu"
                  onClick={() => setMobileMenuOpen(false)}
                  className="p-1.5 rounded-md text-[#9CA3AF] hover:text-[#F3F4F6] hover:bg-[#14161D]"
                >
                  <CloseIcon className="w-4 h-4" />
                </button>
              </div>
              <nav aria-label="Mobile Navigation" className="p-2.5 space-y-0.5">
                {renderNavButtons()}
              </nav>
            </div>

            <div className="p-3.5 border-t border-[#222530] bg-[#0B0C0F] text-[11px] font-mono space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[#6B7280]">Stream</span>
                <StatusBadge status={connectionState} />
              </div>
              <div className="flex items-center justify-between text-[#9CA3AF] tabular-nums">
                <span>Cursor</span>
                <span>seq #{state.latestEventSeq}</span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Main Content Workspace */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Operational Status Header */}
        <header className="sticky top-0 z-30 border-b border-[#222530] bg-[#0E0F13]/95 backdrop-blur-xs px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3 text-xs min-w-0">
            {/* Mobile Brand + Drawer Trigger */}
            <div className="flex items-center gap-2 lg:hidden pr-2 border-r border-[#222530]">
              <button
                type="button"
                aria-label="Open navigation menu"
                onClick={() => setMobileMenuOpen(true)}
                className="p-1.5 rounded-md border border-[#222530] bg-[#14161D] text-[#D1D5DB] hover:border-[#2F3342]"
              >
                <MenuIcon className="w-4 h-4" />
              </button>
              <KravenMark className="w-6 h-6" />
              <span className="font-semibold tracking-wider text-xs">
                KRAVEN
              </span>
            </div>

            {/* Subsystem Health Strip */}
            <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 text-[11px]">
              <div className="flex items-center gap-1.5">
                <span className="text-[#6B7280] font-mono">Plane</span>
                <StatusBadge
                  status={
                    state.backendError
                      ? "offline"
                      : health?.database.status || "connecting"
                  }
                />
              </div>
              <div className="flex items-center gap-1.5">
                <span className="text-[#6B7280] font-mono">Runtime</span>
                <StatusBadge
                  status={health?.agent_runtime.status || "unknown"}
                />
              </div>
              <div className="flex items-center gap-1.5">
                <span className="text-[#6B7280] font-mono">Ollama</span>
                <StatusBadge
                  status={health?.providers.ollama.status || "unknown"}
                />
              </div>
              <div className="hidden sm:flex items-center gap-1.5">
                <span className="text-[#6B7280] font-mono">Gemini</span>
                <StatusBadge
                  status={
                    health?.providers.gemini.configured
                      ? health.providers.gemini.status
                      : "unconfigured"
                  }
                />
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Button
              variant="primary"
              size="sm"
              icon={<PlusIcon className="w-3.5 h-3.5" />}
              onClick={() =>
                dispatch({ type: "SET_CREATE_TASK_OPEN", open: true })
              }
            >
              + Assign Task
            </Button>

            {confirmStop ? (
              <div className="inline-flex items-center gap-1 rounded-md border border-[#EF4444]/60 bg-[#EF4444]/15 p-0.5">
                <button
                  type="button"
                  disabled={stopping}
                  onClick={() => void handleEmergencyStop()}
                  className="px-2.5 py-1 rounded text-[11px] font-mono uppercase bg-[#EF4444] text-white font-semibold hover:bg-[#DC2626] cursor-pointer"
                >
                  {stopping ? "Halting..." : "Confirm Halt"}
                </button>
                <button
                  type="button"
                  disabled={stopping}
                  onClick={() => setConfirmStop(false)}
                  className="px-2 py-1 rounded text-[11px] font-mono text-[#FCA5A5] hover:text-white cursor-pointer"
                >
                  Abort
                </button>
              </div>
            ) : (
              <Button
                variant="danger"
                size="sm"
                icon={<StopOctagonIcon className="w-3.5 h-3.5" />}
                disabled={stopping}
                onClick={() => void handleEmergencyStop()}
                className="font-mono uppercase tracking-wider text-[11px]"
              >
                Emergency Stop
              </Button>
            )}
          </div>
        </header>

        {state.backendError && (
          <div className="bg-[#EF4444]/12 border-b border-[#EF4444]/35 px-5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-[#FCA5A5]">
            <span>
              Rust Control Plane Unreachable ({state.backendError}). Start{" "}
              <code className="font-mono bg-[#09090B] px-1.5 py-0.5 rounded">
                cargo run
              </code>{" "}
              in{" "}
              <code className="font-mono bg-[#09090B] px-1.5 py-0.5 rounded">
                services/control-plane
              </code>
              .
            </span>
            <Button
              variant="danger"
              size="xs"
              onClick={() => void refreshAll()}
            >
              Retry Connection
            </Button>
          </div>
        )}

        <main className="flex-1 p-4 sm:p-6 overflow-x-hidden">
          <div className="max-w-[1600px] mx-auto">{children}</div>
        </main>
      </div>

      <CreateTaskModal />
    </div>
  );
}
