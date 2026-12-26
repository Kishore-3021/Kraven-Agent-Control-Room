import { useState } from "react";
import { DiffViewer } from "../../components/DiffViewer";
import { StatusBadge, formatRelativeTime } from "../../components/StatusBadge";
import { apiClient } from "../../services/apiClient";
import { useControlRoom } from "../../stores/controlRoomStore";
import type { ApprovalRecord } from "../../types/api";

export function ApprovalsView() {
  const { state, dispatch, refreshAll } = useControlRoom();
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pending = state.approvals.filter((a) => a.status === "pending");
  const historical = state.approvals.filter((a) => a.status !== "pending");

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
      setError(err instanceof Error ? err.message : "Failed submitting decision");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-lg font-semibold tracking-tight">
          Human-in-the-Loop Approval Center
        </h1>
        <p className="text-xs text-[#9BA4B4]">
          Consequential actions (merging worktrees, deleting tracked files, running non-allowlisted commands) block execution until explicitly authorized
        </p>
      </div>

      {error && (
        <div className="rounded border border-[#EF4444]/40 bg-[#EF4444]/10 p-3 text-xs text-[#FCA5A5]">
          {error}
        </div>
      )}

      {/* Pending Approvals */}
      <div className="space-y-3">
        <h2 className="text-xs font-mono uppercase tracking-wider text-[#FBBF24]">
          Pending Operator Authorization ({pending.length})
        </h2>

        {pending.length === 0 ? (
          <div className="rounded-md border border-[#232933] bg-[#111419] p-6 text-xs text-[#667085]">
            Zero pending approval requests. All active agents are operating within standard sandbox permissions.
          </div>
        ) : (
          pending.map((apr) => {
            const diffPreview =
              typeof apr.proposed_changes?.diff_preview === "string"
                ? apr.proposed_changes.diff_preview
                : null;

            return (
              <div
                key={apr.id}
                className="rounded-md border border-[#F59E0B]/40 bg-[#111419] p-4 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <StatusBadge status={apr.risk_level} />
                    <span className="font-mono text-xs font-semibold text-[#E6EAF0]">
                      {apr.action_type}
                    </span>
                    <span className="text-xs text-[#9BA4B4]">
                      requested by{" "}
                      <code className="font-mono text-[#C4B5FD]">
                        @{apr.requesting_agent_id}
                      </code>
                    </span>
                  </div>
                  <div className="text-[11px] font-mono text-[#667085]">
                    sha256: {apr.action_sha256.slice(0, 16)}… ·{" "}
                    {formatRelativeTime(apr.created_at)}
                  </div>
                </div>

                <p className="text-xs text-[#E6EAF0]">{apr.reason}</p>

                {diffPreview ? (
                  <DiffViewer
                    title="Proposed Worktree Diff Preview"
                    content={diffPreview}
                    mimeType="text/x-diff"
                  />
                ) : (
                  <pre className="p-3 rounded bg-[#0B0D10] border border-[#232933] text-[11px] font-mono text-[#CBD5E1] overflow-x-auto">
                    {JSON.stringify(apr.proposed_changes, null, 2)}
                  </pre>
                )}

                <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-[#232933]">
                  <input
                    type="text"
                    value={notes[apr.id] || ""}
                    onChange={(e) =>
                      setNotes((prev) => ({
                        ...prev,
                        [apr.id]: e.target.value,
                      }))
                    }
                    placeholder="Optional audit note or rejection reason..."
                    className="flex-1 min-w-[220px] rounded border border-[#232933] bg-[#0B0D10] px-3 py-1.5 text-xs"
                  />
                  <button
                    type="button"
                    disabled={busyId === apr.id}
                    onClick={() => handleDecision(apr, "rejected")}
                    className="px-3.5 py-1.5 rounded border border-[#EF4444]/50 bg-[#EF4444]/10 text-[#F87171] hover:bg-[#EF4444]/20 text-xs font-semibold cursor-pointer"
                  >
                    Reject
                  </button>
                  <button
                    type="button"
                    disabled={busyId === apr.id}
                    onClick={() => handleDecision(apr, "approved")}
                    className="px-4 py-1.5 rounded bg-[#10B981] text-[#0B0D10] hover:bg-[#34D399] text-xs font-semibold cursor-pointer"
                  >
                    Approve Action
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Decision History */}
      <div className="rounded-md border border-[#232933] bg-[#111419] overflow-hidden">
        <div className="px-4 py-2.5 border-b border-[#232933] text-xs font-mono uppercase tracking-wider text-[#9BA4B4]">
          Approval Audit History ({historical.length})
        </div>
        {historical.length === 0 ? (
          <div className="p-4 text-xs text-[#667085]">
            No historical approval decisions yet.
          </div>
        ) : (
          <div className="divide-y divide-[#232933]/70">
            {historical.map((h) => (
              <div
                key={h.id}
                className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <StatusBadge status={h.status} />
                    <span className="font-mono text-[#E6EAF0]">
                      {h.action_type}
                    </span>
                    <span className="text-[#9BA4B4]">{h.reason}</span>
                  </div>
                  {h.decision_note && (
                    <div className="text-[11px] font-mono text-[#667085]">
                      Note: {h.decision_note}
                    </div>
                  )}
                </div>
                <span className="text-[11px] font-mono text-[#667085]">
                  {formatRelativeTime(h.decided_at || h.created_at)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
