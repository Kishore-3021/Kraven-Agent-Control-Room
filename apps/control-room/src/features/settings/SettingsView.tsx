import { useEffect, useState, type FormEvent } from "react";
import { apiClient } from "../../services/apiClient";

export function SettingsView() {
  const [maxRevisions, setMaxRevisions] = useState(2);
  const [maxTurns, setMaxTurns] = useState(12);
  const [timeoutSec, setTimeoutSec] = useState(300);
  const [budgetUsd, setBudgetUsd] = useState(1.0);
  const [requireMergeApproval, setRequireMergeApproval] = useState(true);
  const [paths, setPaths] = useState<{
    repo_root: string;
    workspaces_dir: string;
    artifacts_dir: string;
  } | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  useEffect(() => {
    apiClient
      .getSettings()
      .then((res) => {
        setPaths(res.workspace_defaults);
        const lim = res.settings.execution_limits?.value;
        if (lim) {
          if (typeof lim.default_max_revisions === "number")
            setMaxRevisions(lim.default_max_revisions);
          if (typeof lim.default_max_turns === "number")
            setMaxTurns(lim.default_max_turns);
          if (typeof lim.default_task_timeout_seconds === "number")
            setTimeoutSec(lim.default_task_timeout_seconds);
          if (typeof lim.default_task_budget_usd === "number")
            setBudgetUsd(lim.default_task_budget_usd);
          if (typeof lim.require_approval_for_merge === "boolean")
            setRequireMergeApproval(lim.require_approval_for_merge);
        }
      })
      .catch(() => null);
  }, []);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    await apiClient.patchSettings({
      execution_limits: {
        default_max_revisions: maxRevisions,
        absolute_max_revisions: 5,
        default_max_turns: maxTurns,
        default_task_timeout_seconds: timeoutSec,
        default_task_budget_usd: budgetUsd,
        require_approval_for_merge: requireMergeApproval,
      },
    });
    setSavedNotice("Persisted global execution settings to SQLite.");
  };

  return (
    <div className="space-y-5 max-w-3xl">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold tracking-tight">
            Platform Settings &amp; Safety Guardrails
          </h1>
          <p className="text-xs text-[#9BA4B4]">
            Global revision caps, turn budgets, timeouts, and Windows workspace containment directories
          </p>
        </div>
        {savedNotice && (
          <span className="text-xs font-mono text-[#34D399] bg-[#10B981]/10 border border-[#10B981]/30 px-3 py-1 rounded">
            {savedNotice}
          </span>
        )}
      </div>

      <form
        onSubmit={handleSave}
        className="rounded-md border border-[#232933] bg-[#111419] p-5 space-y-4 text-xs"
      >
        <h2 className="font-mono uppercase tracking-wider text-[#9BA4B4]">
          Bounded Execution Limits
        </h2>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-[#9BA4B4] mb-1">
              Default Max Revision Cycles (0–5)
            </label>
            <input
              type="number"
              min={0}
              max={5}
              value={maxRevisions}
              onChange={(e) => setMaxRevisions(Number(e.target.value))}
              className="w-full rounded border border-[#232933] bg-[#0B0D10] px-3 py-1.5 font-mono"
            />
          </div>

          <div>
            <label className="block text-[#9BA4B4] mb-1">
              Default Max Agent Turns per Attempt (1–30)
            </label>
            <input
              type="number"
              min={1}
              max={30}
              value={maxTurns}
              onChange={(e) => setMaxTurns(Number(e.target.value))}
              className="w-full rounded border border-[#232933] bg-[#0B0D10] px-3 py-1.5 font-mono"
            />
          </div>

          <div>
            <label className="block text-[#9BA4B4] mb-1">
              Attempt Timeout (seconds)
            </label>
            <input
              type="number"
              min={30}
              max={3600}
              value={timeoutSec}
              onChange={(e) => setTimeoutSec(Number(e.target.value))}
              className="w-full rounded border border-[#232933] bg-[#0B0D10] px-3 py-1.5 font-mono"
            />
          </div>

          <div>
            <label className="block text-[#9BA4B4] mb-1">
              Default Task Cloud Budget (USD)
            </label>
            <input
              type="number"
              step="0.10"
              min={0}
              value={budgetUsd}
              onChange={(e) => setBudgetUsd(Number(e.target.value))}
              className="w-full rounded border border-[#232933] bg-[#0B0D10] px-3 py-1.5 font-mono"
            />
          </div>
        </div>

        <label className="flex items-start gap-2.5 pt-2 cursor-pointer">
          <input
            type="checkbox"
            checked={requireMergeApproval}
            onChange={(e) => setRequireMergeApproval(e.target.checked)}
            className="mt-0.5"
          />
          <div>
            <div className="font-medium text-[#E6EAF0]">
              Require Human Approval Before Applying Isolated Worktree Changes
            </div>
            <div className="text-[#9BA4B4]">
              When enabled, even after REVIEWER verifies PASS, changes remain isolated in the task worktree until approved in the Approval Center.
            </div>
          </div>
        </label>

        <div className="pt-2 flex justify-end">
          <button
            type="submit"
            className="px-4 py-1.5 rounded bg-[#38BDF8] text-[#0B0D10] font-semibold cursor-pointer"
          >
            Save Guardrails
          </button>
        </div>
      </form>

      {paths && (
        <div className="rounded-md border border-[#232933] bg-[#111419] p-5 space-y-2 text-xs font-mono">
          <div className="uppercase tracking-wider text-[#9BA4B4] mb-2">
            Server Containment Directories (Read-Only)
          </div>
          <div className="text-[#9BA4B4]">
            Repository Root:{" "}
            <span className="text-[#E6EAF0]">{paths.repo_root}</span>
          </div>
          <div className="text-[#9BA4B4]">
            Isolated Worktrees:{" "}
            <span className="text-[#E6EAF0]">{paths.workspaces_dir}</span>
          </div>
          <div className="text-[#9BA4B4]">
            Immutable Artifacts:{" "}
            <span className="text-[#E6EAF0]">{paths.artifacts_dir}</span>
          </div>
        </div>
      )}
    </div>
  );
}
