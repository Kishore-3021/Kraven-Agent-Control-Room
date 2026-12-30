import { useMemo, useState } from "react";
import { StatusBadge, formatTimestamp } from "../../components/StatusBadge";
import {
  ActivityIcon,
  ApprovalsIcon,
  CheckCircleIcon,
  CpuIcon,
  TerminalIcon,
} from "../../components/ui/Icons";
import { EmptyState, Surface, SurfaceHeader } from "../../components/ui/Primitives";
import type {
  AgentAttemptHistoryItem,
  AgentMessageRecord,
  ApprovalRecord,
  ModelRequestRecord,
  ReviewerFinding,
  TaskDetail,
  ToolExecutionRecord,
} from "../../types/api";

type TimelineFilter =
  | "all"
  | "collaboration"
  | "tools_tests"
  | "models"
  | "approvals";

type TimelineEntry =
  | {
      kind: "attempt";
      id: string;
      ts: number;
      iso: string;
      revision: number;
      attempt: AgentAttemptHistoryItem;
      findings: ReviewerFinding[];
    }
  | {
      kind: "message";
      id: string;
      ts: number;
      iso: string;
      revision: number;
      message: AgentMessageRecord;
    }
  | {
      kind: "tool";
      id: string;
      ts: number;
      iso: string;
      revision: number;
      isTest: boolean;
      tool: ToolExecutionRecord;
    }
  | {
      kind: "model";
      id: string;
      ts: number;
      iso: string;
      revision: number;
      request: ModelRequestRecord;
    }
  | {
      kind: "approval";
      id: string;
      ts: number;
      iso: string;
      revision: number;
      approval: ApprovalRecord;
    };

function parseIsoMs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const ms = new Date(iso).getTime();
  return Number.isNaN(ms) ? 0 : ms;
}

export function ExecutionInspector({ detail }: { detail: TaskDetail }) {
  const [filter, setFilter] = useState<TimelineFilter>("all");
  const [expandedToolIds, setExpandedToolIds] = useState<Record<string, boolean>>(
    {}
  );

  const attemptRevMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const att of detail.attempts) {
      map.set(att.id, att.revision_number);
    }
    return map;
  }, [detail.attempts]);

  const timeline = useMemo<TimelineEntry[]>(() => {
    const items: TimelineEntry[] = [];

    for (const att of detail.attempts) {
      const findings =
        att.phase === "review" && Array.isArray(att.report?.findings)
          ? (att.report?.findings as ReviewerFinding[])
          : [];
      items.push({
        kind: "attempt",
        id: `att-${att.id}`,
        ts: parseIsoMs(att.started_at),
        iso: att.started_at,
        revision: att.revision_number,
        attempt: att,
        findings,
      });
    }

    for (const msg of detail.messages) {
      items.push({
        kind: "message",
        id: `msg-${msg.id}`,
        ts: parseIsoMs(msg.created_at),
        iso: msg.created_at,
        revision: msg.revision_number,
        message: msg,
      });
    }

    for (const te of detail.tool_executions) {
      const rev = attemptRevMap.get(te.attempt_id) ?? 0;
      const isTest =
        te.tool_name === "run_tests" ||
        te.tool_name.toLowerCase().includes("test");
      items.push({
        kind: "tool",
        id: `tool-${te.id}`,
        ts: parseIsoMs(te.created_at),
        iso: te.created_at,
        revision: rev,
        isTest,
        tool: te,
      });
    }

    for (const mr of detail.model_requests) {
      const rev = mr.attempt_id ? attemptRevMap.get(mr.attempt_id) ?? 0 : 0;
      items.push({
        kind: "model",
        id: `mr-${mr.id}`,
        ts: parseIsoMs(mr.created_at),
        iso: mr.created_at,
        revision: rev,
        request: mr,
      });
    }

    for (const apr of detail.approvals) {
      const rev = apr.attempt_id
        ? attemptRevMap.get(apr.attempt_id) ?? detail.task.current_revision
        : detail.task.current_revision;
      items.push({
        kind: "approval",
        id: `apr-${apr.id}`,
        ts: parseIsoMs(apr.created_at),
        iso: apr.created_at,
        revision: rev,
        approval: apr,
      });
    }

    const kindPriority: Record<TimelineEntry["kind"], number> = {
      attempt: 0,
      model: 1,
      tool: 2,
      message: 3,
      approval: 4,
    };

    return items.sort((a, b) => {
      if (a.ts !== b.ts) return a.ts - b.ts;
      return kindPriority[a.kind] - kindPriority[b.kind];
    });
  }, [
    attemptRevMap,
    detail.approvals,
    detail.attempts,
    detail.messages,
    detail.model_requests,
    detail.task.current_revision,
    detail.tool_executions,
  ]);

  const filteredTimeline = useMemo(() => {
    return timeline.filter((entry) => {
      if (filter === "all") return true;
      if (filter === "collaboration") {
        return entry.kind === "attempt" || entry.kind === "message";
      }
      if (filter === "tools_tests") return entry.kind === "tool";
      if (filter === "models") return entry.kind === "model";
      if (filter === "approvals") return entry.kind === "approval";
      return true;
    });
  }, [filter, timeline]);

  const filterButtons: Array<{
    id: TimelineFilter;
    label: string;
    count: number;
  }> = [
    { id: "all", label: "Full Trace", count: timeline.length },
    {
      id: "collaboration",
      label: "Collaboration & Audits",
      count: detail.attempts.length + detail.messages.length,
    },
    {
      id: "tools_tests",
      label: "Tools & Tests",
      count: detail.tool_executions.length,
    },
    {
      id: "models",
      label: "Model Calls",
      count: detail.model_requests.length,
    },
    {
      id: "approvals",
      label: "Approval Gates",
      count: detail.approvals.length,
    },
  ];

  const toggleToolOutput = (id: string) => {
    setExpandedToolIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <Surface className="overflow-hidden">
      <SurfaceHeader
        title="Chronological Execution Inspector"
        subtitle="Persisted execution trace across Builder runs, Reviewer handoffs, audit findings, tests, model invocations, and human gates"
      />

      {/* Filter Bar */}
      <div className="px-4 py-2.5 border-b border-[#222530] bg-[#0B0C0F]/60 flex flex-wrap items-center gap-1.5">
        {filterButtons.map((btn) => {
          const active = filter === btn.id;
          return (
            <button
              key={btn.id}
              type="button"
              onClick={() => setFilter(btn.id)}
              className={`px-2.5 py-1 rounded-md text-[11px] font-mono transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
                active
                  ? "bg-[#8B5CF6]/20 text-[#DDD6FE] border border-[#8B5CF6]/45"
                  : "bg-[#14161D] text-[#9CA3AF] hover:text-[#F3F4F6] border border-[#222530]"
              }`}
            >
              <span>{btn.label}</span>
              <span className="text-[10px] opacity-75 tabular-nums">
                ({btn.count})
              </span>
            </button>
          );
        })}
      </div>

      {filteredTimeline.length === 0 ? (
        <EmptyState
          icon={<ActivityIcon className="w-5 h-5" />}
          title="No Trace Events in Selected Layer"
          description="Execution records appear chronologically as the Rust orchestrator dispatches agent runs and records telemetry."
        />
      ) : (
        <div className="p-4 space-y-3 max-h-[680px] overflow-y-auto">
          {filteredTimeline.map((entry, idx) => {
            const prevRev =
              idx > 0 ? filteredTimeline[idx - 1].revision : -1;
            const showRevBanner = entry.revision !== prevRev;

            return (
              <div key={entry.id} className="space-y-2.5">
                {showRevBanner && (
                  <div className="flex items-center gap-3 pt-1">
                    <span className="px-2 py-0.5 rounded bg-[#14161D] border border-[#2F3342] text-[10px] font-mono uppercase tracking-widest text-[#C4B5FD]">
                      Revision Cycle {entry.revision}
                    </span>
                    <div className="h-px flex-1 bg-[#222530]" />
                  </div>
                )}

                {/* 1. Agent Attempt & Audit Findings */}
                {entry.kind === "attempt" && (
                  <div className="rounded-lg border border-[#2F3342] bg-[#14161D] p-3.5 space-y-2.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-mono font-semibold uppercase tracking-wider ${
                            entry.attempt.phase === "build"
                              ? "bg-[#8B5CF6]/20 text-[#DDD6FE] border border-[#8B5CF6]/40"
                              : "bg-[#10B981]/14 text-[#6EE7B7] border border-[#10B981]/35"
                          }`}
                        >
                          {entry.attempt.phase === "build"
                            ? `Builder Execution · @${
                                detail.task.builder_agent_id || "builder"
                              }`
                            : `Independent Audit · @${
                                detail.task.reviewer_agent_id || "reviewer"
                              }`}
                        </span>
                        <span className="font-mono text-[11px] text-[#9CA3AF]">
                          run #{entry.attempt.attempt_number} ·{" "}
                          {entry.attempt.provider}:{entry.attempt.model_name} ·{" "}
                          {entry.attempt.turn_count} turn(s)
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[11px] text-[#6B7280] tabular-nums">
                          {formatTimestamp(entry.iso)}
                        </span>
                        <StatusBadge status={entry.attempt.status} />
                      </div>
                    </div>

                    {entry.attempt.routing_reason && (
                      <div className="text-[11px] font-mono text-[#9CA3AF] bg-[#0B0C0F] border border-[#222530] rounded px-2.5 py-1">
                        Routing decision: {entry.attempt.routing_reason}
                      </div>
                    )}

                    {(entry.attempt.error_message ||
                      entry.attempt.decision_summary) && (
                      <p
                        className={`leading-relaxed ${
                          entry.attempt.error_message
                            ? "text-[#FCA5A5]"
                            : "text-[#E5E7EB]"
                        }`}
                      >
                        {entry.attempt.error_message ||
                          entry.attempt.decision_summary}
                      </p>
                    )}

                    {/* Inline Reviewer Audit Findings */}
                    {entry.findings.length > 0 && (
                      <div className="pt-2 border-t border-[#222530] space-y-2">
                        <div className="text-[10px] font-mono uppercase tracking-wider text-[#FBBF24]">
                          Evidence-Backed Audit Findings ({entry.findings.length})
                        </div>
                        {entry.findings.map((f) => (
                          <div
                            key={f.id}
                            className="rounded-md border border-[#222530] bg-[#0E0F13] p-3 space-y-1.5"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-medium text-[#F3F4F6]">
                                <span className="font-mono text-[#A78BFA] mr-1.5">
                                  [{f.id}]
                                </span>
                                {f.title}
                              </span>
                              <StatusBadge status={f.severity} />
                            </div>
                            <p className="text-[#D1D5DB]">{f.description}</p>
                            <div className="rounded bg-[#0B0C0F] border border-[#222530] p-2 font-mono text-[11px]">
                              <div className="text-[#9CA3AF]">
                                {f.evidence.file_path}
                                {f.evidence.line_start
                                  ? `:${f.evidence.line_start}`
                                  : ""}
                              </div>
                              <div className="text-[#D1D5DB] mt-0.5 break-all">
                                {f.evidence.snippet_or_output}
                              </div>
                            </div>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px] text-[#9CA3AF]">
                              <div>
                                <strong className="text-[#F3F4F6]">
                                  Correction:
                                </strong>{" "}
                                {f.recommended_correction}
                              </div>
                              <div>
                                <strong className="text-[#F3F4F6]">
                                  Verification:
                                </strong>{" "}
                                {f.verification_method}
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* 2. Inter-Agent Handoff Message */}
                {entry.kind === "message" && (
                  <div className="ml-3 pl-3.5 border-l-2 border-[#8B5CF6]/50 py-1 space-y-1 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                      <span className="text-[#C4B5FD]">
                        Handoff · @{entry.message.from_agent_id} &rarr; @
                        {entry.message.to_agent_id} ·{" "}
                        <span className="text-[#9CA3AF]">
                          {entry.message.message_type}
                        </span>
                      </span>
                      <span className="text-[#6B7280] tabular-nums">
                        {formatTimestamp(entry.iso)}
                      </span>
                    </div>
                    <p className="text-[#D1D5DB] leading-relaxed">
                      {entry.message.summary}
                    </p>
                  </div>
                )}

                {/* 3. Tool Execution or Test Suite Run */}
                {entry.kind === "tool" && (
                  <div
                    className={`ml-3 rounded-md border p-3 text-xs space-y-1.5 ${
                      entry.isTest
                        ? "border-[#10B981]/30 bg-[#10B981]/5"
                        : "border-[#222530] bg-[#0E0F13]"
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        {entry.isTest ? (
                          <CheckCircleIcon className="w-3.5 h-3.5 text-[#34D399]" />
                        ) : (
                          <TerminalIcon className="w-3.5 h-3.5 text-[#A78BFA]" />
                        )}
                        <span className="font-mono font-semibold text-[#F3F4F6]">
                          {entry.isTest ? "Test Execution" : "Tool Call"}:{" "}
                          {entry.tool.tool_name}
                        </span>
                        <span className="font-mono text-[11px] text-[#C4B5FD]">
                          @{entry.tool.agent_id} · turn #{entry.tool.turn_number}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 font-mono text-[11px]">
                        <span className="text-[#9CA3AF] tabular-nums">
                          {entry.tool.duration_ms}ms
                          {entry.tool.exit_code !== null
                            ? ` · exit ${entry.tool.exit_code}`
                            : ""}
                        </span>
                        <span className="text-[#6B7280] tabular-nums">
                          {formatTimestamp(entry.iso)}
                        </span>
                        <StatusBadge status={entry.tool.status} />
                      </div>
                    </div>

                    <div className="font-mono text-[11px] text-[#9CA3AF] break-all">
                      args: {JSON.stringify(entry.tool.arguments_redacted)}
                    </div>

                    {entry.tool.output_preview && (
                      <div className="space-y-1">
                        <pre
                          className={`p-2 rounded bg-[#0B0C0F] border border-[#222530] font-mono text-[11px] text-[#D1D5DB] overflow-x-auto ${
                            expandedToolIds[entry.tool.id]
                              ? "max-h-72"
                              : "max-h-16 overflow-y-hidden"
                          }`}
                        >
                          {entry.tool.output_preview}
                        </pre>
                        {entry.tool.output_preview.split("\n").length > 3 && (
                          <button
                            type="button"
                            onClick={() => toggleToolOutput(entry.tool.id)}
                            className="text-[11px] font-mono text-[#A78BFA] hover:text-[#C4B5FD] cursor-pointer"
                          >
                            {expandedToolIds[entry.tool.id]
                              ? "Collapse output"
                              : "Show full output"}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* 4. Model Invocation */}
                {entry.kind === "model" && (
                  <div className="ml-3 rounded-md border border-[#222530] bg-[#0B0C0F] px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
                    <div className="flex flex-wrap items-center gap-2">
                      <CpuIcon className="w-3.5 h-3.5 text-[#9CA3AF]" />
                      <span className="text-[#C4B5FD]">
                        @{entry.request.agent_id || "agent"}
                      </span>
                      <span className="text-[#6B7280]">
                        turn #{entry.request.turn_number}
                      </span>
                      <span className="text-[#F3F4F6]">
                        {entry.request.provider}:{entry.request.model_name}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2.5 tabular-nums text-[#9CA3AF]">
                      <span>{entry.request.latency_ms}ms</span>
                      <span>
                        {(entry.request.total_tokens ?? 0).toLocaleString()} tok
                      </span>
                      <span>
                        {entry.request.estimated_cost_usd === null
                          ? "N/A"
                          : entry.request.is_cost_estimate
                            ? `$${entry.request.estimated_cost_usd.toFixed(5)} Est.`
                            : "$0.00 Local"}
                      </span>
                      <span className="text-[#6B7280]">
                        {formatTimestamp(entry.iso)}
                      </span>
                      <StatusBadge status={entry.request.status} />
                    </div>
                  </div>
                )}

                {/* 5. Human Approval Gate */}
                {entry.kind === "approval" && (
                  <div className="rounded-lg border border-[#F59E0B]/40 bg-[#F59E0B]/8 p-3.5 text-xs space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <ApprovalsIcon className="w-4 h-4 text-[#FBBF24]" />
                        <span className="font-mono font-semibold text-[#F3F4F6]">
                          Approval Gate · {entry.approval.action_type}
                        </span>
                        <StatusBadge status={entry.approval.risk_level} />
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[11px] text-[#9CA3AF] tabular-nums">
                          sha256:{entry.approval.action_sha256.slice(0, 12)}
                        </span>
                        <StatusBadge status={entry.approval.status} />
                      </div>
                    </div>
                    <p className="text-[#E5E7EB]">{entry.approval.reason}</p>
                    {entry.approval.decision_note && (
                      <div className="text-[11px] font-mono text-[#FCD34D]">
                        Operator Note: {entry.approval.decision_note}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </Surface>
  );
}
