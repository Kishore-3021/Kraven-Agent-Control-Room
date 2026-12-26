import { useState } from "react";
import { StatusBadge, formatTimestamp } from "../components/StatusBadge";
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

export function ActivityPage() {
  const { state } = useControlRoom();
  const [category, setCategory] = useState("all");
  const [agentFilter, setAgentFilter] = useState("all");
  const [taskFilter, setTaskFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [expandedSeq, setExpandedSeq] = useState<number | null>(null);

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
    <div className="space-y-4">
      <div>
        <h1 className="text-lg font-semibold tracking-tight">
          Chronological Activity &amp; Execution Trace
        </h1>
        <p className="text-xs text-[#9BA4B4]">
          Immutable SQLite-backed event ledger with correlation IDs and structured evidence payloads
        </p>
      </div>

      {/* Filter Bar */}
      <div className="rounded-md border border-[#232933] bg-[#111419] p-3 flex flex-wrap items-center gap-2.5">
        <select
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          className="rounded border border-[#232933] bg-[#0B0D10] px-2.5 py-1.5 text-xs text-[#E6EAF0]"
        >
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>
              Category: {c}
            </option>
          ))}
        </select>

        <select
          value={agentFilter}
          onChange={(e) => setAgentFilter(e.target.value)}
          className="rounded border border-[#232933] bg-[#0B0D10] px-2.5 py-1.5 text-xs text-[#E6EAF0]"
        >
          <option value="all">All Agents</option>
          {state.agents.map((a) => (
            <option key={a.id} value={a.id}>
              {a.display_name}
            </option>
          ))}
        </select>

        <select
          value={taskFilter}
          onChange={(e) => setTaskFilter(e.target.value)}
          className="rounded border border-[#232933] bg-[#0B0D10] px-2.5 py-1.5 text-xs text-[#E6EAF0] max-w-xs"
        >
          <option value="all">All Tasks</option>
          {state.tasks.map((t) => (
            <option key={t.id} value={t.id}>
              {t.title.slice(0, 36)}
            </option>
          ))}
        </select>

        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Filter by summary, event type, or correlation ID..."
          className="flex-1 min-w-[200px] rounded border border-[#232933] bg-[#0B0D10] px-3 py-1.5 text-xs text-[#E6EAF0]"
        />
      </div>

      {/* Events List */}
      <div className="rounded-md border border-[#232933] bg-[#111419] overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-8 text-center text-xs text-[#667085]">
            No events match the active filters.
          </div>
        ) : (
          <div className="divide-y divide-[#232933]/70">
            {filtered.map((evt) => {
              const expanded = expandedSeq === evt.seq;
              return (
                <div key={evt.seq} className="hover:bg-[#171B22]">
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedSeq(expanded ? null : evt.seq)
                    }
                    className="w-full text-left px-4 py-2.5 flex flex-wrap items-center gap-3 text-xs cursor-pointer"
                  >
                    <span className="font-mono text-[11px] text-[#667085] tabular-nums w-14">
                      #{evt.seq}
                    </span>
                    <span className="font-mono text-[11px] text-[#9BA4B4] tabular-nums w-20">
                      {formatTimestamp(evt.timestamp)}
                    </span>
                    <StatusBadge status={evt.severity} />
                    <span className="px-2 py-0.5 rounded bg-[#1F242D] font-mono text-[11px] text-[#38BDF8]">
                      {evt.event_type}
                    </span>
                    {evt.agent_id && (
                      <span className="font-mono text-[11px] text-[#C4B5FD]">
                        @{evt.agent_id}
                      </span>
                    )}
                    <span className="text-[#E6EAF0] flex-1 min-w-[220px]">
                      {evt.summary}
                    </span>
                  </button>

                  {expanded && (
                    <div className="px-4 pb-3 pt-1 bg-[#0E1116] border-t border-[#232933]/60 text-[11px] font-mono space-y-1.5">
                      <div className="flex flex-wrap gap-4 text-[#9BA4B4]">
                        <span>event_id: {evt.event_id}</span>
                        <span>correlation_id: {evt.correlation_id}</span>
                        <span>source: {evt.source}</span>
                        {evt.task_id && <span>task_id: {evt.task_id}</span>}
                        {evt.attempt_id && (
                          <span>attempt_id: {evt.attempt_id}</span>
                        )}
                      </div>
                      <pre className="p-2.5 rounded bg-[#0B0D10] border border-[#232933] text-[#CBD5E1] overflow-x-auto">
                        {JSON.stringify(evt.payload, null, 2)}
                      </pre>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
