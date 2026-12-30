import { useState } from "react";
import { StatusBadge, formatTimestamp } from "../components/StatusBadge";
import { ActivityIcon, ArrowRightIcon, SearchIcon } from "../components/ui/Icons";
import {
  Button,
  EmptyState,
  Input,
  PageHeader,
  Select,
  Surface,
} from "../components/ui/Primitives";
import { useControlRoom } from "../stores/controlRoomStore";

const CATEGORIES = [
  "all",
  "task",
  "agent",
  "tool",
  "model",
  "message",
  "approval",
  "test",
  "artifact",
  "memory",
  "system",
];

function categoryPillTone(category: string, severity: string): string {
  if (severity === "error") {
    return "bg-[#EF4444]/14 text-[#FCA5A5] border-[#EF4444]/35";
  }
  switch (category) {
    case "approval":
      return "bg-[#F59E0B]/14 text-[#FCD34D] border-[#F59E0B]/35";
    case "agent":
    case "message":
      return "bg-[#8B5CF6]/16 text-[#DDD6FE] border-[#8B5CF6]/40";
    case "tool":
    case "test":
      return "bg-[#10B981]/12 text-[#6EE7B7] border-[#10B981]/30";
    case "task":
    case "artifact":
      return "bg-[#A78BFA]/14 text-[#C4B5FD] border-[#A78BFA]/35";
    default:
      return "bg-[#14161D] text-[#D1D5DB] border-[#2F3342]";
  }
}

export function ActivityPage() {
  const { state, dispatch } = useControlRoom();
  const [category, setCategory] = useState("all");
  const [agentFilter, setAgentFilter] = useState("all");
  const [taskFilter, setTaskFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [expandedSeq, setExpandedSeq] = useState<number | null>(null);

  const hasFilters =
    category !== "all" ||
    agentFilter !== "all" ||
    taskFilter !== "all" ||
    search.trim().length > 0;

  const filtered = [...state.events]
    .reverse()
    .filter((e) => (category === "all" ? true : e.category === category))
    .filter((e) => (agentFilter === "all" ? true : e.agent_id === agentFilter))
    .filter((e) => (taskFilter === "all" ? true : e.task_id === taskFilter))
    .filter((e) => {
      if (!search.trim()) return true;
      const q = search.toLowerCase();
      return (
        e.summary.toLowerCase().includes(q) ||
        e.event_type.toLowerCase().includes(q) ||
        e.correlation_id.toLowerCase().includes(q)
      );
    });

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="04 · Immutable Event Ledger"
        title="Chronological Activity & Execution Trace"
        subtitle="SQLite-persisted event stream ordered strictly by monotonic sequence cursor with correlation IDs and structured evidence payloads."
        actions={
          <div className="text-[11px] font-mono text-[#9CA3AF] bg-[#0E0F13] border border-[#222530] rounded-lg px-3 py-1.5 tabular-nums">
            Showing <span className="text-[#F3F4F6]">{filtered.length}</span> of{" "}
            <span className="text-[#F3F4F6]">{state.events.length}</span>{" "}
            hydrated events
          </div>
        }
      />

      {/* Multi-Control Filter Bar */}
      <Surface className="p-3.5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2.5 items-center">
        <div className="lg:col-span-2">
          <Select
            aria-label="Filter by event category"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
          >
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                Category: {c}
              </option>
            ))}
          </Select>
        </div>

        <div className="lg:col-span-2">
          <Select
            aria-label="Filter by agent"
            value={agentFilter}
            onChange={(e) => setAgentFilter(e.target.value)}
          >
            <option value="all">All Agents</option>
            {state.agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.display_name} (@{a.id})
              </option>
            ))}
          </Select>
        </div>

        <div className="lg:col-span-3">
          <Select
            aria-label="Filter by task"
            value={taskFilter}
            onChange={(e) => setTaskFilter(e.target.value)}
          >
            <option value="all">All Tasks</option>
            {state.tasks.map((t) => (
              <option key={t.id} value={t.id}>
                {t.title.length > 42 ? `${t.title.slice(0, 42)}…` : t.title}
              </option>
            ))}
          </Select>
        </div>

        <div className={hasFilters ? "lg:col-span-4" : "lg:col-span-5"}>
          <Input
            type="text"
            leftIcon={<SearchIcon className="w-3.5 h-3.5" />}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by summary, event type, or correlation ID..."
          />
        </div>

        {hasFilters && (
          <div className="lg:col-span-1 flex justify-end">
            <Button
              variant="ghost"
              size="xs"
              onClick={() => {
                setCategory("all");
                setAgentFilter("all");
                setTaskFilter("all");
                setSearch("");
              }}
            >
              Reset
            </Button>
          </div>
        )}
      </Surface>

      {/* Aligned Event Ledger */}
      <Surface className="overflow-hidden">
        {filtered.length === 0 ? (
          <EmptyState
            icon={<ActivityIcon className="w-5 h-5" />}
            title="No Events Match Active Filters"
            description="Adjust your category, agent, task, or text search criteria to inspect matching ledger entries."
          />
        ) : (
          <div className="divide-y divide-[#222530]/70">
            {filtered.map((evt) => {
              const expanded = expandedSeq === evt.seq;
              return (
                <div
                  key={evt.seq}
                  className="hover:bg-[#14161D]/70 transition-colors"
                >
                  <button
                    type="button"
                    onClick={() => setExpandedSeq(expanded ? null : evt.seq)}
                    className="w-full text-left px-4 py-2.5 grid grid-cols-1 md:grid-cols-[60px_72px_70px_210px_1fr] items-center gap-2.5 text-xs cursor-pointer"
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
                    <div className="min-w-0">
                      <span
                        className={`inline-block max-w-full truncate px-2 py-0.5 rounded border font-mono text-[11px] ${categoryPillTone(
                          evt.category,
                          evt.severity
                        )}`}
                        title={evt.event_type}
                      >
                        {evt.event_type}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      {evt.agent_id && (
                        <span className="font-mono text-[11px] text-[#C4B5FD] shrink-0">
                          @{evt.agent_id}
                        </span>
                      )}
                      <span className="text-[#E5E7EB] break-words">
                        {evt.summary}
                      </span>
                    </div>
                  </button>

                  {expanded && (
                    <div className="px-4 pb-3.5 pt-2 bg-[#0B0C0F] border-t border-[#222530]/80 text-[11px] font-mono space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-3 text-[#9CA3AF]">
                        <div className="flex flex-wrap gap-x-4 gap-y-1">
                          <span>event_id: {evt.event_id}</span>
                          <span>correlation_id: {evt.correlation_id}</span>
                          <span>source: {evt.source}</span>
                          {evt.attempt_id && (
                            <span>attempt_id: {evt.attempt_id}</span>
                          )}
                        </div>
                        {evt.task_id && (
                          <Button
                            variant="secondary"
                            size="xs"
                            onClick={() =>
                              dispatch({
                                type: "NAVIGATE",
                                section: "tasks",
                                taskId: evt.task_id,
                              })
                            }
                          >
                            <span>Inspect Task</span>
                            <ArrowRightIcon className="w-3 h-3" />
                          </Button>
                        )}
                      </div>
                      <pre className="p-3 rounded-md bg-[#09090B] border border-[#222530] text-[#D1D5DB] overflow-x-auto">
                        {JSON.stringify(evt.payload, null, 2)}
                      </pre>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Surface>
    </div>
  );
}
