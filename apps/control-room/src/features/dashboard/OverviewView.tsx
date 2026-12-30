import { motion } from "framer-motion";
import {
  StatusBadge,
  formatBytes,
  formatRelativeTime,
  formatTimestamp,
} from "../../components/StatusBadge";
import {
  ActivityIcon,
  ArrowRightIcon,
  CpuIcon,
  ShieldLockIcon,
  TasksIcon,
} from "../../components/ui/Icons";
import {
  Button,
  EmptyState,
  MetricCard,
  PageHeader,
  Surface,
  SurfaceHeader,
} from "../../components/ui/Primitives";
import { useControlRoom } from "../../stores/controlRoomStore";

export function OverviewView() {
  const { state, dispatch } = useControlRoom();
  const overview = state.overview;
  const counts = overview?.task_counts;
  const health = overview?.system_health;

  const completedCount = counts?.completed ?? 0;
  const failedCount = counts?.failed ?? 0;
  const runningCount = counts?.running ?? 0;
  const queuedCount = counts?.queued ?? 0;
  const pendingApprovals = overview?.pending_approvals_count ?? 0;
  const terminalTotal = completedCount + failedCount;
  const successRate =
    terminalTotal > 0 ? Math.round((completedCount / terminalTotal) * 100) : null;

  const activeTasks = state.tasks.filter((t) =>
    [
      "queued",
      "preparing_workspace",
      "building",
      "reviewing",
      "revision_requested",
      "awaiting_approval",
      "paused",
    ].includes(t.status)
  );

  const recentEvents = [...state.events].reverse().slice(0, 14);

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="01 · Operational Command Center"
        title="Operations Overview"
        subtitle="Real-time authoritative telemetry across the Rust Control Plane, Python Agent Runtime, isolated Git worktrees, and hybrid model providers."
        actions={
          overview && (
            <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono bg-[#0E0F13] border border-[#222530] rounded-lg px-3 py-1.5">
              <span className="text-[#6B7280]">Policy:</span>
              <span className="text-[#C4B5FD]">
                {overview.routing_summary.default_mode}
              </span>
              <span className="text-[#2F3342]">|</span>
              <span className="text-[#6B7280]">VRAM Slots:</span>
              <span className="text-[#F3F4F6] tabular-nums">
                {overview.routing_summary.ollama_max_concurrent_requests}
              </span>
              {overview.routing_summary.prefer_cross_provider_review && (
                <>
                  <span className="text-[#2F3342]">|</span>
                  <span className="text-[#34D399]">Cross-Verify</span>
                </>
              )}
            </div>
          )
        }
      />

      {/* Primary Operational Metrics */}
      <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-5 gap-3.5">
        <MetricCard
          label="Active Execution"
          value={runningCount}
          subtext={`${queuedCount} queued in scheduler`}
          accent={runningCount > 0 ? "violet" : "default"}
        />
        <MetricCard
          label="Queued Tasks"
          value={queuedCount}
          subtext={`${state.tasks.length} total persisted tasks`}
          accent="default"
        />
        <MetricCard
          label="Approval Gates"
          value={pendingApprovals}
          subtext={
            pendingApprovals > 0
              ? "Operator decision required"
              : "All gates clear"
          }
          accent={pendingApprovals > 0 ? "amber" : "default"}
        />
        <MetricCard
          label="Completed Tasks"
          value={completedCount}
          subtext={
            successRate !== null
              ? `${successRate}% terminal pass rate`
              : "Awaiting first completion"
          }
          accent="emerald"
        />
        <MetricCard
          label="Failed / Halted"
          value={failedCount}
          subtext={`${counts?.cancelled ?? 0} cancelled`}
          accent={failedCount > 0 ? "crimson" : "default"}
        />
      </div>

      {/* Outcome Health & Active Pipeline Strip */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <Surface className="xl:col-span-8 flex flex-col justify-between">
          <SurfaceHeader
            title="Agent Fleet Availability"
            subtitle="Registered execution and specialist audit agents managed by the Rust registry"
            actions={
              <Button
                variant="ghost"
                size="xs"
                onClick={() =>
                  dispatch({ type: "NAVIGATE", section: "agents" })
                }
              >
                <span>Inspect Fleet</span>
                <ArrowRightIcon className="w-3.5 h-3.5" />
              </Button>
            }
          />

          <div className="p-4">
            {state.agents.length === 0 ? (
              <EmptyState
                title="No Agents Hydrated"
                description="Waiting for agent registry snapshot from the Rust Control Plane."
              />
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
                {state.agents.map((agent) => (
                  <motion.button
                    key={agent.id}
                    type="button"
                    layout
                    onClick={() =>
                      dispatch({
                        type: "NAVIGATE",
                        section: "agents",
                        agentId: agent.id,
                      })
                    }
                    className="text-left rounded-lg border border-[#222530] bg-[#14161D] p-3.5 hover:border-[#8B5CF6]/50 hover:bg-[#181B24] transition-colors cursor-pointer flex flex-col justify-between gap-3"
                  >
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-[#F3F4F6] truncate">
                            {agent.display_name}
                          </div>
                          <div className="text-[10px] font-mono uppercase tracking-wider text-[#A78BFA] truncate mt-0.5">
                            @{agent.id} · {agent.role}
                          </div>
                        </div>
                        <StatusBadge status={agent.status} />
                      </div>
                      <p className="text-xs text-[#9CA3AF] line-clamp-2 leading-relaxed">
                        {agent.current_operation || agent.description}
                      </p>
                    </div>

                    <div className="pt-2.5 border-t border-[#222530] space-y-1 text-[11px] font-mono">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[#6B7280]">Model</span>
                        <span className="text-[#D1D5DB] truncate">
                          {agent.current_provider && agent.current_model
                            ? `${agent.current_provider}:${agent.current_model}`
                            : "Standby"}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[#6B7280]">Assignment</span>
                        <span className="text-[#9CA3AF] truncate">
                          {agent.current_task_id
                            ? agent.current_task_id.slice(0, 14)
                            : "Unassigned"}
                        </span>
                      </div>
                    </div>
                  </motion.button>
                ))}
              </div>
            )}
          </div>

          {/* Outcome Distribution Bar */}
          <div className="px-4 py-3 border-t border-[#222530] bg-[#0B0C0F]/60 rounded-b-lg">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono mb-2">
              <span className="text-[#9CA3AF] uppercase tracking-wider">
                Pipeline Outcome Distribution
              </span>
              <span className="text-[#9CA3AF] tabular-nums">
                {completedCount} passed · {runningCount + queuedCount} active ·{" "}
                {failedCount} failed
              </span>
            </div>
            <div className="h-2 w-full rounded-full bg-[#14161D] overflow-hidden flex">
              {state.tasks.length > 0 ? (
                <>
                  <div
                    className="bg-[#10B981] transition-all"
                    style={{
                      width: `${(completedCount / state.tasks.length) * 100}%`,
                    }}
                    title={`Completed: ${completedCount}`}
                  />
                  <div
                    className="bg-[#8B5CF6] transition-all"
                    style={{
                      width: `${
                        ((runningCount + queuedCount + pendingApprovals) /
                          state.tasks.length) *
                        100
                      }%`,
                    }}
                    title={`Active/Queued: ${runningCount + queuedCount}`}
                  />
                  <div
                    className="bg-[#EF4444] transition-all"
                    style={{
                      width: `${(failedCount / state.tasks.length) * 100}%`,
                    }}
                    title={`Failed: ${failedCount}`}
                  />
                </>
              ) : (
                <div className="w-full bg-[#1B1E27]" />
              )}
            </div>
          </div>
        </Surface>

        {/* Provider Status & Local Hardware Telemetry */}
        <Surface className="xl:col-span-4">
          <SurfaceHeader
            title="Providers & Host Telemetry"
            subtitle="Cloud & local inference status + machine utilization"
            actions={
              <Button
                variant="ghost"
                size="xs"
                onClick={() =>
                  dispatch({ type: "NAVIGATE", section: "models" })
                }
              >
                <span>Configure</span>
                <ArrowRightIcon className="w-3.5 h-3.5" />
              </Button>
            }
          />

          {health ? (
            <div className="p-4 space-y-3 text-xs">
              {/* Local Ollama */}
              <div className="rounded-md border border-[#222530] bg-[#14161D] p-3 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-[#F3F4F6]">
                    Local Ollama Daemon
                  </span>
                  <StatusBadge status={health.providers.ollama.status} />
                </div>
                <div className="text-[11px] font-mono text-[#9CA3AF]">
                  {health.providers.ollama.available_models.length} quantized
                  models · Builder:{" "}
                  <span className="text-[#D1D5DB]">
                    {health.providers.ollama.default_builder_model || "—"}
                  </span>
                </div>
                {health.providers.ollama.loaded_models.length > 0 ? (
                  <div className="text-[11px] font-mono text-[#34D399] pt-0.5">
                    VRAM Resident:{" "}
                    {health.providers.ollama.loaded_models
                      .map(
                        (m) => `${m.name} (${formatBytes(m.size_vram_bytes)})`
                      )
                      .join(", ")}
                  </div>
                ) : (
                  <div className="text-[11px] font-mono text-[#6B7280]">
                    VRAM idle (0 models resident)
                  </div>
                )}
              </div>

              {/* Google Gemini */}
              <div className="rounded-md border border-[#222530] bg-[#14161D] p-3 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-[#F3F4F6]">
                    Google Gemini API
                  </span>
                  <StatusBadge
                    status={
                      health.providers.gemini.configured
                        ? health.providers.gemini.status
                        : "unconfigured"
                    }
                  />
                </div>
                <div className="text-[11px] font-mono text-[#9CA3AF] flex items-center gap-1.5">
                  <ShieldLockIcon className="w-3.5 h-3.5 text-[#A78BFA]" />
                  <span>
                    {health.providers.gemini.configured
                      ? `Server key active · ${
                          health.providers.gemini.default_reviewer_model ||
                          "gemini-2.5-pro"
                        }`
                      : "Server key unset · Local-only mode"}
                  </span>
                </div>
              </div>

              {/* Host CPU & Memory */}
              <div className="rounded-md border border-[#222530] bg-[#14161D] p-3 space-y-2.5">
                <div className="flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider text-[#9CA3AF]">
                  <CpuIcon className="w-3.5 h-3.5 text-[#A78BFA]" />
                  <span>Local Host Resources</span>
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between text-[11px] font-mono tabular-nums">
                    <span className="text-[#9CA3AF]">CPU Utilization</span>
                    <span className="text-[#F3F4F6]">
                      {health.host_resources.cpu_usage_percent.toFixed(1)}%
                    </span>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-[#09090B] overflow-hidden">
                    <div
                      className="h-full bg-[#8B5CF6] transition-all"
                      style={{
                        width: `${Math.min(
                          100,
                          Math.max(0, health.host_resources.cpu_usage_percent)
                        )}%`,
                      }}
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between text-[11px] font-mono tabular-nums">
                    <span className="text-[#9CA3AF]">System Memory</span>
                    <span className="text-[#F3F4F6]">
                      {(health.host_resources.memory_used_mb / 1024).toFixed(1)}{" "}
                      /{" "}
                      {(health.host_resources.memory_total_mb / 1024).toFixed(1)}{" "}
                      GB ({health.host_resources.memory_usage_percent.toFixed(1)}
                      %)
                    </span>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-[#09090B] overflow-hidden">
                    <div
                      className="h-full bg-[#A78BFA] transition-all"
                      style={{
                        width: `${Math.min(
                          100,
                          Math.max(
                            0,
                            health.host_resources.memory_usage_percent
                          )
                        )}%`,
                      }}
                    />
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="p-6 text-xs text-[#6B7280] font-mono">
              Awaiting host telemetry snapshot...
            </div>
          )}
        </Surface>
      </div>

      {/* Active Tasks Snapshot (when tasks exist) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <Surface className="xl:col-span-5">
          <SurfaceHeader
            title="Recent & Active Tasks"
            subtitle="Click any task to open the full Execution Inspector"
            actions={
              <Button
                variant="ghost"
                size="xs"
                onClick={() => dispatch({ type: "NAVIGATE", section: "tasks" })}
              >
                <span>All Tasks</span>
                <ArrowRightIcon className="w-3.5 h-3.5" />
              </Button>
            }
          />
          {state.tasks.length === 0 ? (
            <EmptyState
              icon={<TasksIcon className="w-5 h-5" />}
              title="No Tasks Submitted Yet"
              description="Assign a software engineering task to watch BUILDER and REVIEWER collaborate inside an isolated worktree."
            />
          ) : (
            <div className="divide-y divide-[#222530]/80">
              {(activeTasks.length > 0 ? activeTasks : state.tasks)
                .slice(0, 5)
                .map((task) => (
                  <button
                    key={task.id}
                    type="button"
                    onClick={() =>
                      dispatch({
                        type: "NAVIGATE",
                        section: "tasks",
                        taskId: task.id,
                      })
                    }
                    className="w-full text-left px-4 py-3 hover:bg-[#14161D] transition-colors cursor-pointer space-y-1.5"
                  >
                    <div className="flex items-start justify-between gap-2.5">
                      <span className="text-xs font-medium text-[#F3F4F6] line-clamp-1">
                        {task.title}
                      </span>
                      <StatusBadge status={task.status} />
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-[#6B7280]">
                      <span className="truncate">
                        <span className="text-[#C4B5FD]">
                          @{task.builder_agent_id || "builder"}
                        </span>{" "}
                        &rarr;{" "}
                        <span className="text-[#A78BFA]">
                          @{task.reviewer_agent_id || "reviewer"}
                        </span>{" "}
                        · rev {task.current_revision}/{task.max_revisions}
                      </span>
                      <span className="shrink-0 tabular-nums">
                        {formatRelativeTime(task.updated_at)}
                      </span>
                    </div>
                  </button>
                ))}
            </div>
          )}
        </Surface>

        {/* Chronological Live Event Stream */}
        <Surface className="xl:col-span-7 overflow-hidden">
          <SurfaceHeader
            title="Live Execution Activity"
            subtitle="Immutable event stream ordered strictly by SQLite sequence cursor"
            actions={
              <Button
                variant="ghost"
                size="xs"
                onClick={() =>
                  dispatch({ type: "NAVIGATE", section: "activity" })
                }
              >
                <span>Full Ledger</span>
                <ArrowRightIcon className="w-3.5 h-3.5" />
              </Button>
            }
          />

          {recentEvents.length === 0 ? (
            <EmptyState
              icon={<ActivityIcon className="w-5 h-5" />}
              title="No Execution Events Recorded"
              description="Real-time task transitions, model calls, tool executions, and audit verdicts stream here automatically."
            />
          ) : (
            <div className="divide-y divide-[#222530]/70 max-h-[380px] overflow-y-auto">
              {recentEvents.map((evt) => (
                <div
                  key={evt.seq}
                  onClick={() => {
                    if (evt.task_id) {
                      dispatch({
                        type: "NAVIGATE",
                        section: "tasks",
                        taskId: evt.task_id,
                      });
                    }
                  }}
                  className={`px-4 py-2.5 grid grid-cols-1 sm:grid-cols-[56px_70px_68px_1fr] items-start gap-2.5 text-xs hover:bg-[#14161D] transition-colors ${
                    evt.task_id ? "cursor-pointer" : ""
                  }`}
                >
                  <span className="font-mono text-[11px] text-[#6B7280] tabular-nums">
                    #{evt.seq}
                  </span>
                  <span className="font-mono text-[11px] text-[#9CA3AF] tabular-nums">
                    {formatTimestamp(evt.timestamp)}
                  </span>
                  <div>
                    <StatusBadge status={evt.severity} />
                  </div>
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[11px] text-[#C4B5FD]">
                        {evt.event_type}
                      </span>
                      {evt.agent_id && (
                        <span className="font-mono text-[10px] text-[#9CA3AF] bg-[#14161D] border border-[#222530] px-1.5 rounded">
                          @{evt.agent_id}
                        </span>
                      )}
                    </div>
                    <p className="text-[#D1D5DB] leading-relaxed break-words">
                      {evt.summary}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Surface>
      </div>
    </div>
  );
}
