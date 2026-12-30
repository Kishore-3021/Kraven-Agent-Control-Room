import { useMemo, useState } from "react";
import { DiffViewer } from "../../components/DiffViewer";
import {
  StatusBadge,
  formatRelativeTime,
  formatTimestamp,
} from "../../components/StatusBadge";
import {
  ApprovalsIcon,
  ArrowRightIcon,
  GitBranchIcon,
  ShieldLockIcon,
} from "../../components/ui/Icons";
import {
  Button,
  EmptyState,
  Input,
  PageHeader,
  Surface,
  SurfaceHeader,
  normalizeWindowsPath,
} from "../../components/ui/Primitives";
import { apiClient } from "../../services/apiClient";
import { useControlRoom } from "../../stores/controlRoomStore";
import type { ApprovalRecord } from "../../types/api";

function extractTargetMetadata(changes: Record<string, unknown>) {
  const branch =
    typeof changes.branch_name === "string"
      ? changes.branch_name
      : typeof changes.git_branch === "string"
        ? changes.git_branch
        : null;
  const worktree =
    typeof changes.worktree_path === "string"
      ? normalizeWindowsPath(changes.worktree_path)
      : typeof changes.target_path === "string"
        ? normalizeWindowsPath(changes.target_path)
        : null;
  const files = Array.isArray(changes.changed_files)
    ? (changes.changed_files as string[])
    : Array.isArray(changes.files)
      ? (changes.files as string[])
      : [];
  const command =
    typeof changes.command === "string" ? changes.command : null;

  return { branch, worktree, files, command };
}

export function ApprovalsView() {
  const { state, dispatch, refreshAll } = useControlRoom();
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pending = useMemo(
    () =>
      state.approvals
        .filter((a) => a.status === "pending")
        .sort(
          (a, b) =>
            new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
        ),
    [state.approvals]
  );

  const historical = useMemo(
    () =>
      state.approvals
        .filter((a) => a.status !== "pending")
        .sort((a, b) => {
          const tsB = new Date(b.decided_at || b.created_at).getTime();
          const tsA = new Date(a.decided_at || a.created_at).getTime();
          return tsB - tsA;
        }),
    [state.approvals]
  );

  const handleDecision = async (
    approval: ApprovalRecord,
    decision: "approved" | "rejected"
  ) => {
    setBusyId(approval.id);
    setError(null);
    try {
      const updated = await apiClient.decideApproval(
        approval.id,
        decision,
        notes[approval.id]?.trim() || undefined
      );
      dispatch({ type: "UPSERT_APPROVAL", approval: updated });
      await refreshAll();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed submitting decision"
      );
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="08 · Governance & Authorization"
        title="Human-in-the-Loop Approval Center"
        subtitle="Consequential operations (merging isolated worktree changes, deleting tracked files, running non-allowlisted commands) pause execution until explicitly authorized."
        actions={
          <div className="inline-flex items-center gap-2 text-[11px] font-mono bg-[#0E0F13] border border-[#222530] rounded-lg px-3 py-1.5">
            <ShieldLockIcon className="w-3.5 h-3.5 text-[#A78BFA]" />
            <span className="text-[#9CA3AF]">SHA-256 Action Binding Active</span>
          </div>
        }
      />

      {error && (
        <div className="rounded-md border border-[#EF4444]/40 bg-[#EF4444]/10 p-3 text-xs text-[#FCA5A5]">
          {error}
        </div>
      )}

      {/* Pending Operator Authorization */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h2
            className={`text-xs font-mono uppercase tracking-wider ${
              pending.length > 0 ? "text-[#FBBF24]" : "text-[#9CA3AF]"
            }`}
          >
            Pending Operator Authorization ({pending.length})
          </h2>
        </div>

        {pending.length === 0 ? (
          <Surface>
            <EmptyState
              icon={<ApprovalsIcon className="w-5 h-5" />}
              title="Zero Pending Approval Requests"
              description="All active agents are currently operating within standard least-privilege sandbox permissions."
            />
          </Surface>
        ) : (
          pending.map((apr) => {
            const diffPreview =
              typeof apr.proposed_changes?.diff_preview === "string"
                ? apr.proposed_changes.diff_preview
                : null;
            const meta = extractTargetMetadata(apr.proposed_changes || {});
            const linkedTask = state.tasks.find((t) => t.id === apr.task_id);

            return (
              <Surface
                key={apr.id}
                className="border-[#F59E0B]/45 p-4 space-y-3.5"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusBadge status={apr.risk_level} />
                      <span className="font-mono text-xs font-semibold text-[#F3F4F6]">
                        {apr.action_type}
                      </span>
                      <span className="text-xs text-[#9CA3AF]">
                        requested by{" "}
                        <code className="font-mono text-[#C4B5FD]">
                          @{apr.requesting_agent_id}
                        </code>
                      </span>
                    </div>
                    {linkedTask && (
                      <div className="text-xs text-[#9CA3AF]">
                        Task:{" "}
                        <button
                          type="button"
                          onClick={() =>
                            dispatch({
                              type: "NAVIGATE",
                              section: "tasks",
                              taskId: linkedTask.id,
                            })
                          }
                          className="text-[#C4B5FD] hover:underline font-medium cursor-pointer"
                        >
                          {linkedTask.title}
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="text-[11px] font-mono text-[#6B7280] tabular-nums">
                    sha256:{apr.action_sha256.slice(0, 16)}… ·{" "}
                    {formatRelativeTime(apr.created_at)}
                  </div>
                </div>

                <p className="text-xs text-[#E5E7EB] leading-relaxed">
                  {apr.reason}
                </p>

                {/* Target Files / Branch / Command Metadata Strip */}
                {(meta.branch ||
                  meta.worktree ||
                  meta.command ||
                  meta.files.length > 0) && (
                  <div className="rounded-md border border-[#222530] bg-[#14161D] p-3 text-[11px] font-mono space-y-1.5">
                    {meta.branch && (
                      <div className="flex items-center gap-2 text-[#D1D5DB]">
                        <GitBranchIcon className="w-3.5 h-3.5 text-[#A78BFA]" />
                        <span>Branch: {meta.branch}</span>
                      </div>
                    )}
                    {meta.worktree && (
                      <div className="text-[#9CA3AF] break-all">
                        Target Resource: {meta.worktree}
                      </div>
                    )}
                    {meta.command && (
                      <div className="text-[#FCD34D] break-all">
                        Command: {meta.command}
                      </div>
                    )}
                    {meta.files.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                        {meta.files.map((f) => (
                          <span
                            key={f}
                            className="px-2 py-0.5 rounded bg-[#0B0C0F] border border-[#222530] text-[#D1D5DB]"
                          >
                            {f}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {diffPreview ? (
                  <DiffViewer
                    title="Proposed Worktree Diff Preview"
                    content={diffPreview}
                    mimeType="text/x-diff"
                  />
                ) : (
                  <pre className="p-3 rounded-md bg-[#0B0C0F] border border-[#222530] text-[11px] font-mono text-[#D1D5DB] overflow-x-auto max-h-64">
                    {JSON.stringify(apr.proposed_changes, null, 2)}
                  </pre>
                )}

                <div className="flex flex-wrap items-center gap-2.5 pt-2.5 border-t border-[#222530]">
                  <div className="flex-1 min-w-[220px]">
                    <Input
                      type="text"
                      value={notes[apr.id] || ""}
                      onChange={(e) =>
                        setNotes((prev) => ({
                          ...prev,
                          [apr.id]: e.target.value,
                        }))
                      }
                      placeholder="Optional operator audit note or rejection reason..."
                    />
                  </div>
                  <Button
                    variant="danger"
                    size="sm"
                    disabled={busyId === apr.id}
                    onClick={() => void handleDecision(apr, "rejected")}
                  >
                    Reject
                  </Button>
                  <Button
                    variant="success"
                    size="sm"
                    disabled={busyId === apr.id}
                    onClick={() => void handleDecision(apr, "approved")}
                  >
                    Approve Action
                  </Button>
                </div>
              </Surface>
            );
          })
        )}
      </div>

      {/* Historical Audit Trail */}
      <Surface className="overflow-hidden">
        <SurfaceHeader
          title={`Approval Audit History (${historical.length})`}
          subtitle="Immutable operator authorization log sorted most-recent first"
        />
        {historical.length === 0 ? (
          <EmptyState
            title="No Historical Decisions"
            description="Completed approval and rejection decisions will be permanently logged here."
          />
        ) : (
          <div className="divide-y divide-[#222530]/70">
            {historical.map((h) => (
              <div
                key={h.id}
                className="px-4 py-3 grid grid-cols-1 md:grid-cols-[110px_1fr_auto] items-start gap-3 text-xs hover:bg-[#14161D]/60"
              >
                <div className="pt-0.5">
                  <StatusBadge status={h.status} />
                </div>

                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-semibold text-[#F3F4F6]">
                      {h.action_type}
                    </span>
                    <span className="font-mono text-[11px] text-[#C4B5FD]">
                      @{h.requesting_agent_id}
                    </span>
                    <span className="text-[#D1D5DB]">{h.reason}</span>
                  </div>
                  {h.decision_note && (
                    <div className="text-[11px] font-mono text-[#9CA3AF]">
                      Note: {h.decision_note}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2.5 font-mono text-[11px] text-[#6B7280] tabular-nums shrink-0">
                  <span title={h.decided_at || h.created_at}>
                    {formatTimestamp(h.decided_at || h.created_at)} ·{" "}
                    {formatRelativeTime(h.decided_at || h.created_at)}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      dispatch({
                        type: "NAVIGATE",
                        section: "tasks",
                        taskId: h.task_id,
                      })
                    }
                    className="text-[#A78BFA] hover:text-[#C4B5FD] inline-flex items-center gap-0.5 cursor-pointer"
                    title="Inspect task"
                  >
                    <span>Task</span>
                    <ArrowRightIcon className="w-3 h-3" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Surface>
    </div>
  );
}
