import { useEffect, useState } from "react";
import { DiffViewer } from "../../components/DiffViewer";
import {
  StatusBadge,
  formatBytes,
  formatRelativeTime,
  formatTimestamp,
} from "../../components/StatusBadge";
import { apiClient } from "../../services/apiClient";
import { useControlRoom } from "../../stores/controlRoomStore";
import type { ReviewerFinding, TaskDetail } from "../../types/api";

type InspectorTab = "artifacts" | "dialogue" | "telemetry";

export function TasksView() {
  const { state, dispatch, refreshAll } = useControlRoom();
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("artifacts");
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [selectedArtifactId, setSelectedArtifactId] = useState<string | null>(
    null
  );
  const [artifactContent, setArtifactContent] = useState<{
    name: string;
    mimeType: string;
    content: string;
  } | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const filteredTasks = state.tasks
    .filter((t) => (statusFilter === "all" ? true : t.status === statusFilter))
    .filter((t) => {
      const q = searchQuery.trim().toLowerCase();
      if (!q) return true;
      return (
        t.title.toLowerCase().includes(q) ||
        t.id.toLowerCase().includes(q) ||
        (t.git_branch_name || "").toLowerCase().includes(q) ||
        (t.reviewer_agent_id || "").toLowerCase().includes(q)
      );
    });

  useEffect(() => {
    if (!state.selectedTaskId) {
      setDetail(null);
      return;
    }
    let active = true;
    apiClient
      .getTaskDetail(state.selectedTaskId)
      .then((res) => {
        if (!active) return;
        setDetail(res);
        if (res.artifacts.length > 0) {
          const preferred =
            res.artifacts.find((a) => a.artifact_type === "git_diff") ||
            res.artifacts[res.artifacts.length - 1];
          setSelectedArtifactId((prev) =>
            res.artifacts.some((a) => a.id === prev) ? prev : preferred.id
          );
        } else {
          setSelectedArtifactId(null);
          setArtifactContent(null);
        }
      })
      .catch(() => {
        if (active) setDetail(null);
      });
    return () => {
      active = false;
    };
  }, [state.selectedTaskId, state.latestEventSeq]);

  useEffect(() => {
    if (!selectedArtifactId) {
      setArtifactContent(null);
      return;
    }
    let active = true;
    apiClient
      .getArtifactContent(selectedArtifactId)
      .then((res) => {
        if (active) {
          setArtifactContent({
            name: res.artifact.name,
            mimeType: res.artifact.mime_type,
            content: res.content,
          });
        }
      })
      .catch(() => {
        if (active) setArtifactContent(null);
      });
    return () => {
      active = false;
    };
  }, [selectedArtifactId]);

  const runTaskAction = async (fn: (taskId: string) => Promise<unknown>) => {
    if (!detail) return;
    setActionBusy(true);
    setActionError(null);
    try {
      await fn(detail.task.id);
      await refreshAll();
      const updated = await apiClient.getTaskDetail(detail.task.id);
      setDetail(updated);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Operation failed");
    } finally {
      setActionBusy(false);
    }
  };

  // Extract latest Reviewer findings if any exist
  const latestReviewAttempt = detail?.attempts
    .filter((a) => a.phase === "review" && a.report)
    .slice(-1)[0];
  const latestFindings: ReviewerFinding[] =
    (latestReviewAttempt?.report?.findings as ReviewerFinding[] | undefined) ||
    [];
  const criteriaVerifications =
    (latestReviewAttempt?.report?.criteria_verification as
      | Array<{ criterion_index: number; verified: boolean; evidence: string }>
      | undefined) || [];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight">
            Task Orchestration &amp; Artifacts
          </h1>
          <p className="text-xs text-[#9BA4B4]">
            Manage development tasks, inspect isolated worktree diffs, trace inter-agent dialogue, and control execution
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search title, ID, branch, agent..."
            className="rounded border border-[#232933] bg-[#111419] px-2.5 py-1.5 text-xs text-[#E6EAF0] w-56"
          />
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded border border-[#232933] bg-[#111419] px-2.5 py-1.5 text-xs text-[#E6EAF0]"
          >
            <option value="all">All Statuses ({state.tasks.length})</option>
            <option value="queued">Queued</option>
            <option value="building">Building</option>
            <option value="reviewing">Reviewing</option>
            <option value="awaiting_approval">Awaiting Approval</option>
            <option value="completed">Completed</option>
            <option value="failed">Failed</option>
            <option value="cancelled">Cancelled</option>
          </select>
          <button
            type="button"
            onClick={() =>
              dispatch({ type: "SET_CREATE_TASK_OPEN", open: true })
            }
            className="px-3 py-1.5 rounded bg-[#38BDF8] text-[#0B0D10] font-semibold text-xs hover:bg-[#7DD3FC] cursor-pointer"
          >
            + New Task
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left Task List */}
        <div className="lg:col-span-4 rounded-md border border-[#232933] bg-[#111419] overflow-hidden">
          <div className="px-3.5 py-2.5 border-b border-[#232933] text-xs font-mono uppercase tracking-wider text-[#9BA4B4]">
            Tasks ({filteredTasks.length})
          </div>
          <div className="max-h-[72vh] overflow-y-auto divide-y divide-[#232933]/70">
            {filteredTasks.length === 0 ? (
              <div className="p-5 text-xs text-[#667085]">
                No tasks match the selected filter.
              </div>
            ) : (
              filteredTasks.map((t) => {
                const selected = t.id === state.selectedTaskId;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() =>
                      dispatch({
                        type: "NAVIGATE",
                        section: "tasks",
                        taskId: t.id,
                      })
                    }
                    className={`w-full text-left p-3.5 transition-colors cursor-pointer ${
                      selected ? "bg-[#1F242D]" : "hover:bg-[#171B22]"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-xs font-semibold text-[#E6EAF0] line-clamp-2">
                        {t.title}
                      </span>
                      <StatusBadge status={t.status} className="shrink-0" />
                    </div>
                    <div className="mt-2 flex items-center justify-between text-[11px] font-mono text-[#667085]">
                      <span>
                        @{t.reviewer_agent_id || "reviewer"} · rev{" "}
                        {t.current_revision}/{t.max_revisions} ·{" "}
                        {t.privacy_level}
                      </span>
                      <span>{formatRelativeTime(t.created_at)}</span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Right Task Detail Inspector */}
        <div className="lg:col-span-8 space-y-4">
          {!detail ? (
            <div className="rounded-md border border-[#232933] bg-[#111419] p-8 text-center text-xs text-[#667085]">
              Select a task or submit a new task to inspect execution history, Reviewer findings, and generated diffs.
            </div>
          ) : (
            <>
              <div className="rounded-md border border-[#232933] bg-[#111419] p-4 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <h2 className="text-base font-semibold">
                        {detail.task.title}
                      </h2>
                      <StatusBadge status={detail.task.status} />
                      <StatusBadge status={detail.task.privacy_level} />
                    </div>
                    <div className="text-[11px] font-mono text-[#667085] mt-1">
                      id: {detail.task.id} · branch:{" "}
                      {detail.task.git_branch_name || "pending"} · agents:{" "}
                      <span className="text-[#38BDF8]">
                        @{detail.task.builder_agent_id || "builder"}
                      </span>{" "}
                      &rarr;{" "}
                      <span className="text-[#C4B5FD]">
                        @{detail.task.reviewer_agent_id || "reviewer"}
                      </span>{" "}
                      · revision: {detail.task.current_revision}/
                      {detail.task.max_revisions} · Est. spend: $
                      {detail.task.spent_est_usd.toFixed(4)}
                    </div>
                  </div>

                  {/* Lifecycle Controls */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {["failed", "cancelled"].includes(detail.task.status) && (
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() => runTaskAction(apiClient.retryTask)}
                        className="px-2.5 py-1 rounded border border-[#38BDF8]/50 bg-[#38BDF8]/12 text-[#38BDF8] hover:bg-[#38BDF8]/20 text-xs font-medium cursor-pointer"
                      >
                        Retry Task
                      </button>
                    )}
                    {!["completed", "failed", "cancelled", "paused"].includes(
                      detail.task.status
                    ) && (
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() => runTaskAction(apiClient.pauseTask)}
                        className="px-2.5 py-1 rounded border border-[#2E3644] bg-[#171B22] text-xs hover:border-[#38BDF8] cursor-pointer"
                      >
                        Pause
                      </button>
                    )}
                    {detail.task.status === "paused" && (
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() => runTaskAction(apiClient.resumeTask)}
                        className="px-2.5 py-1 rounded border border-[#10B981]/40 bg-[#10B981]/10 text-[#34D399] text-xs cursor-pointer"
                      >
                        Resume
                      </button>
                    )}
                    {!["completed", "failed", "cancelled"].includes(
                      detail.task.status
                    ) && (
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() => runTaskAction(apiClient.cancelTask)}
                        className="px-2.5 py-1 rounded border border-[#EF4444]/40 bg-[#EF4444]/10 text-[#F87171] text-xs cursor-pointer"
                      >
                        Cancel
                      </button>
                    )}
                    {detail.task.isolated_worktree_path &&
                      !["building", "reviewing"].includes(
                        detail.task.status
                      ) && (
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => runTaskAction(apiClient.rollbackTask)}
                          className="px-2.5 py-1 rounded border border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#FBBF24] text-xs cursor-pointer"
                        >
                          Rollback Worktree
                        </button>
                      )}
                  </div>
                </div>

                {actionError && (
                  <div className="rounded border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-2 text-xs text-[#FCA5A5]">
                    {actionError}
                  </div>
                )}

                <p className="text-xs text-[#CBD5E1] whitespace-pre-line">
                  {detail.task.description}
                </p>

                {/* Bounded Collaboration Pipeline Stepper */}
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5 pt-1">
                  {[
                    { key: "queued", label: "1. Queued" },
                    {
                      key: "building",
                      label: `2. Build (@${detail.task.builder_agent_id || "builder"})`,
                    },
                    {
                      key: "reviewing",
                      label: `3. Review (@${detail.task.reviewer_agent_id || "reviewer"})`,
                    },
                    { key: "awaiting_approval", label: "4. Approval Gate" },
                    { key: "completed", label: "5. Completed" },
                  ].map((step, idx) => {
                    const statusOrder: Record<string, number> = {
                      queued: 0,
                      preparing_workspace: 1,
                      building: 1,
                      revision_requested: 1,
                      reviewing: 2,
                      awaiting_approval: 3,
                      completed: 4,
                    };
                    const currentIdx = statusOrder[detail.task.status] ?? -1;
                    const isDone =
                      detail.task.status === "completed" || idx < currentIdx;
                    const isActive =
                      detail.task.status !== "completed" && idx === currentIdx;
                    const tone = isDone
                      ? "border-[#10B981]/40 bg-[#10B981]/10 text-[#34D399]"
                      : isActive
                        ? "border-[#38BDF8] bg-[#38BDF8]/12 text-[#38BDF8]"
                        : "border-[#232933] bg-[#0E1116] text-[#667085]";
                    return (
                      <div
                        key={step.key}
                        className={`rounded border px-2.5 py-1.5 text-[11px] font-mono truncate ${tone}`}
                      >
                        {step.label}
                      </div>
                    );
                  })}
                </div>

                {detail.task.failure_message && (
                  <div className="rounded border border-[#EF4444]/40 bg-[#EF4444]/10 p-3 text-xs text-[#FCA5A5]">
                    <span className="font-mono font-semibold">
                      [{detail.task.failure_code || "FAILED"}]
                    </span>{" "}
                    {detail.task.failure_message}
                  </div>
                )}

                {/* Acceptance Criteria & Verification Matrix */}
                <div className="pt-2 border-t border-[#232933]">
                  <div className="text-[11px] font-mono uppercase text-[#667085] mb-1.5">
                    Acceptance Criteria ({detail.task.acceptance_criteria.length})
                  </div>
                  <div className="space-y-1.5">
                    {detail.task.acceptance_criteria.map((crit, idx) => {
                      const verif = criteriaVerifications.find(
                        (c) => c.criterion_index === idx
                      );
                      return (
                        <div
                          key={idx}
                          className="rounded border border-[#232933] bg-[#171B22] px-3 py-2 text-xs flex items-start justify-between gap-3"
                        >
                          <div>
                            <div className="text-[#E6EAF0]">
                              <span className="font-mono text-[#667085] mr-2">
                                #{idx + 1}
                              </span>
                              {crit}
                            </div>
                            {verif?.evidence && (
                              <div className="text-[11px] font-mono text-[#9BA4B4] mt-1">
                                Reviewer evidence: {verif.evidence}
                              </div>
                            )}
                          </div>
                          {verif && (
                            <StatusBadge
                              status={verif.verified ? "pass" : "failed"}
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Deep Inspection Tab Bar */}
              <div className="flex flex-wrap gap-2 border-b border-[#232933] pb-2">
                <button
                  type="button"
                  onClick={() => setInspectorTab("artifacts")}
                  className={`px-3 py-1.5 rounded text-xs font-mono cursor-pointer border ${
                    inspectorTab === "artifacts"
                      ? "bg-[#1F242D] border-[#38BDF8] text-[#E6EAF0]"
                      : "bg-[#111419] border-[#232933] text-[#9BA4B4]"
                  }`}
                >
                  Artifacts &amp; Diffs ({detail.artifacts.length})
                </button>
                <button
                  type="button"
                  onClick={() => setInspectorTab("dialogue")}
                  className={`px-3 py-1.5 rounded text-xs font-mono cursor-pointer border ${
                    inspectorTab === "dialogue"
                      ? "bg-[#1F242D] border-[#38BDF8] text-[#E6EAF0]"
                      : "bg-[#111419] border-[#232933] text-[#9BA4B4]"
                  }`}
                >
                  Agent Dialogue &amp; Attempts ({detail.messages.length} msgs ·{" "}
                  {detail.attempts.length} runs)
                </button>
                <button
                  type="button"
                  onClick={() => setInspectorTab("telemetry")}
                  className={`px-3 py-1.5 rounded text-xs font-mono cursor-pointer border ${
                    inspectorTab === "telemetry"
                      ? "bg-[#1F242D] border-[#38BDF8] text-[#E6EAF0]"
                      : "bg-[#111419] border-[#232933] text-[#9BA4B4]"
                  }`}
                >
                  Tool &amp; Model Trace ({detail.tool_executions.length} tools ·{" "}
                  {detail.model_requests.length} LLM)
                </button>
              </div>

              {/* TAB 1: Artifacts, Diffs & Reviewer Findings */}
              {inspectorTab === "artifacts" && (
                <>
                  {latestFindings.length > 0 && (
                    <div className="rounded-md border border-[#232933] bg-[#111419] p-4 space-y-2.5">
                      <div className="text-xs font-mono uppercase tracking-wider text-[#9BA4B4]">
                        Independent Reviewer Findings ({latestFindings.length})
                      </div>
                      {latestFindings.map((f) => (
                        <div
                          key={f.id}
                          className="rounded border border-[#232933] bg-[#171B22] p-3 text-xs space-y-1.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-[#E6EAF0]">
                              <span className="font-mono text-[#9BA4B4] mr-2">
                                {f.id}
                              </span>
                              {f.title}
                            </span>
                            <StatusBadge status={f.severity} />
                          </div>
                          <p className="text-[#CBD5E1]">{f.description}</p>
                          <div className="rounded bg-[#0B0D10] border border-[#232933] p-2 font-mono text-[11px] text-[#9BA4B4]">
                            <div>
                              Evidence: {f.evidence.file_path}
                              {f.evidence.line_start
                                ? `:${f.evidence.line_start}`
                                : ""}
                            </div>
                            <div className="text-[#CBD5E1] mt-0.5">
                              {f.evidence.snippet_or_output}
                            </div>
                          </div>
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px] text-[#9BA4B4]">
                            <div>
                              <strong className="text-[#E6EAF0]">Fix:</strong>{" "}
                              {f.recommended_correction}
                            </div>
                            <div>
                              <strong className="text-[#E6EAF0]">
                                Verify:
                              </strong>{" "}
                              {f.verification_method}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="rounded-md border border-[#232933] bg-[#111419] p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-mono uppercase tracking-wider text-[#9BA4B4]">
                        Generated Artifacts &amp; Diffs ({detail.artifacts.length})
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {detail.artifacts.map((art) => (
                          <button
                            key={art.id}
                            type="button"
                            onClick={() => setSelectedArtifactId(art.id)}
                            className={`px-2.5 py-1 rounded border text-[11px] font-mono cursor-pointer ${
                              selectedArtifactId === art.id
                                ? "border-[#38BDF8] bg-[#1F242D] text-[#E6EAF0]"
                                : "border-[#232933] bg-[#171B22] text-[#9BA4B4]"
                            }`}
                          >
                            {art.name} ({formatBytes(art.size_bytes)})
                          </button>
                        ))}
                      </div>
                    </div>

                    {artifactContent ? (
                      <DiffViewer
                        title={artifactContent.name}
                        content={artifactContent.content}
                        mimeType={artifactContent.mimeType}
                      />
                    ) : (
                      <div className="text-xs text-[#667085] py-4">
                        No artifacts recorded for this task yet.
                      </div>
                    )}
                  </div>
                </>
              )}

              {/* TAB 2: Inter-Agent Dialogue & Attempt Runs */}
              {inspectorTab === "dialogue" && (
                <div className="space-y-4">
                  <div className="rounded-md border border-[#232933] bg-[#111419] p-4 space-y-2.5">
                    <div className="text-xs font-mono uppercase tracking-wider text-[#9BA4B4]">
                      Structured Inter-Agent Handoffs ({detail.messages.length})
                    </div>
                    {detail.messages.length === 0 ? (
                      <div className="text-xs text-[#667085]">
                        No inter-agent handoffs recorded yet.
                      </div>
                    ) : (
                      detail.messages.map((m) => (
                        <div
                          key={m.id}
                          className="rounded border border-[#232933] bg-[#171B22] p-3 text-xs space-y-1.5"
                        >
                          <div className="flex items-center justify-between font-mono text-[11px]">
                            <span className="text-[#C4B5FD]">
                              @{m.from_agent_id} &rarr; @{m.to_agent_id} ·{" "}
                              {m.message_type} · rev {m.revision_number}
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

                  <div className="rounded-md border border-[#232933] bg-[#111419] p-4 space-y-2.5">
                    <div className="text-xs font-mono uppercase tracking-wider text-[#9BA4B4]">
                      Bounded Execution Attempts ({detail.attempts.length})
                    </div>
                    {detail.attempts.length === 0 ? (
                      <div className="text-xs text-[#667085]">
                        No attempts dispatched yet.
                      </div>
                    ) : (
                      detail.attempts.map((att) => (
                        <div
                          key={att.id}
                          className="rounded border border-[#232933] bg-[#171B22] p-3 text-xs space-y-1"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-mono font-semibold text-[#38BDF8]">
                              #{att.attempt_number} · {att.phase.toUpperCase()}{" "}
                              (rev {att.revision_number}) · @{att.id.slice(0, 12)}
                            </span>
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-[11px] text-[#9BA4B4]">
                                {att.provider}:{att.model_name} ·{" "}
                                {att.turn_count} turn(s)
                              </span>
                              <StatusBadge status={att.status} />
                            </div>
                          </div>
                          {att.routing_reason && (
                            <div className="text-[11px] font-mono text-[#667085]">
                              Route rationale: {att.routing_reason}
                            </div>
                          )}
                          <div className="text-[#CBD5E1]">
                            {att.error_message || att.decision_summary || "—"}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}

              {/* TAB 3: Granular Tool & Model Invocation Trace */}
              {inspectorTab === "telemetry" && (
                <div className="space-y-4">
                  <div className="rounded-md border border-[#232933] bg-[#111419] overflow-hidden">
                    <div className="px-4 py-2.5 border-b border-[#232933] text-xs font-mono uppercase tracking-wider text-[#9BA4B4]">
                      Task Model Invocations ({detail.model_requests.length})
                    </div>
                    {detail.model_requests.length === 0 ? (
                      <div className="p-4 text-xs text-[#667085]">
                        No LLM calls recorded for this task yet.
                      </div>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs font-mono">
                          <thead className="bg-[#141820] text-[#667085] text-[11px]">
                            <tr>
                              <th className="px-3 py-2">Turn</th>
                              <th className="px-3 py-2">Agent</th>
                              <th className="px-3 py-2">Provider:Model</th>
                              <th className="px-3 py-2">Latency</th>
                              <th className="px-3 py-2">Tokens (In/Out/Tot)</th>
                              <th className="px-3 py-2">Cost</th>
                              <th className="px-3 py-2">Status</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#232933]/70 tabular-nums">
                            {detail.model_requests.map((mr) => (
                              <tr key={mr.id}>
                                <td className="px-3 py-2">#{mr.turn_number}</td>
                                <td className="px-3 py-2 text-[#C4B5FD]">
                                  @{mr.agent_id || "agent"}
                                </td>
                                <td className="px-3 py-2 text-[#E6EAF0]">
                                  {mr.provider}:{mr.model_name}
                                </td>
                                <td className="px-3 py-2">{mr.latency_ms}ms</td>
                                <td className="px-3 py-2">
                                  {mr.prompt_tokens ?? 0}/
                                  {mr.completion_tokens ?? 0}/
                                  {mr.total_tokens ?? 0}
                                </td>
                                <td className="px-3 py-2">
                                  {mr.estimated_cost_usd === null
                                    ? "N/A"
                                    : mr.is_cost_estimate
                                      ? `$${mr.estimated_cost_usd.toFixed(5)} Est.`
                                      : "$0.00 (Local)"}
                                </td>
                                <td className="px-3 py-2">
                                  <StatusBadge status={mr.status} />
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                  <div className="rounded-md border border-[#232933] bg-[#111419] p-4 space-y-2.5">
                    <div className="text-xs font-mono uppercase tracking-wider text-[#9BA4B4]">
                      Contained Tool Executions ({detail.tool_executions.length})
                    </div>
                    {detail.tool_executions.length === 0 ? (
                      <div className="text-xs text-[#667085]">
                        No workspace tools executed yet.
                      </div>
                    ) : (
                      detail.tool_executions.map((te) => (
                        <div
                          key={te.id}
                          className="rounded border border-[#232933] bg-[#171B22] p-3 text-xs space-y-1"
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-mono font-semibold text-[#38BDF8]">
                              @{te.agent_id} · turn #{te.turn_number} ·{" "}
                              {te.tool_name}
                            </span>
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-[11px] text-[#667085] tabular-nums">
                                {te.duration_ms}ms
                                {te.exit_code !== null
                                  ? ` · exit ${te.exit_code}`
                                  : ""}
                              </span>
                              <StatusBadge status={te.status} />
                            </div>
                          </div>
                          <div className="font-mono text-[11px] text-[#9BA4B4] truncate">
                            args: {JSON.stringify(te.arguments_redacted)}
                          </div>
                          {te.output_preview && (
                            <pre className="p-2 rounded bg-[#0B0D10] border border-[#232933] font-mono text-[11px] text-[#CBD5E1] overflow-x-auto max-h-28">
                              {te.output_preview}
                            </pre>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
