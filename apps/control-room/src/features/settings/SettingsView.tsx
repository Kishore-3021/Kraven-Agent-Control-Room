import { useEffect, useState, type FormEvent } from "react";
import { ShieldLockIcon } from "../../components/ui/Icons";
import {
  Button,
  Input,
  PageHeader,
  Surface,
  SurfaceHeader,
  SwitchToggle,
  normalizeWindowsPath,
} from "../../components/ui/Primitives";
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
    <div className="space-y-5">
      <PageHeader
        eyebrow="09 · Platform Configuration"
        title="System Settings & Safety Guardrails"
        subtitle="Configure bounded collaboration ceilings, execution timeouts, merge authorization policy, and inspect Windows containment paths."
        actions={
          savedNotice && (
            <span className="text-xs font-mono text-[#34D399] bg-[#10B981]/10 border border-[#10B981]/30 px-3 py-1.5 rounded-md">
              {savedNotice}
            </span>
          )
        }
      />

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        {/* Group 1: Bounded Execution & Governance */}
        <Surface className="xl:col-span-7 overflow-hidden">
          <SurfaceHeader
            title="Bounded Collaboration & Budget Limits"
            subtitle="Default task orchestration ceilings enforced by the Rust Control Plane"
          />

          <form onSubmit={handleSave} className="p-5 space-y-4 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-[#D1D5DB] font-medium mb-1">
                  Default Max Revision Cycles (0–5)
                </label>
                <Input
                  type="number"
                  min={0}
                  max={5}
                  value={maxRevisions}
                  onChange={(e) => setMaxRevisions(Number(e.target.value))}
                  className="font-mono tabular-nums"
                />
                <p className="text-[11px] text-[#6B7280] mt-1">
                  Hard cap on BUILDER &harr; REVIEWER feedback iterations
                </p>
              </div>

              <div>
                <label className="block text-[#D1D5DB] font-medium mb-1">
                  Max Agent Turns per Attempt (1–30)
                </label>
                <Input
                  type="number"
                  min={1}
                  max={30}
                  value={maxTurns}
                  onChange={(e) => setMaxTurns(Number(e.target.value))}
                  className="font-mono tabular-nums"
                />
                <p className="text-[11px] text-[#6B7280] mt-1">
                  Prevents runaway tool-calling loops inside a single phase
                </p>
              </div>

              <div>
                <label className="block text-[#D1D5DB] font-medium mb-1">
                  Attempt Execution Timeout (seconds)
                </label>
                <Input
                  type="number"
                  min={30}
                  max={3600}
                  value={timeoutSec}
                  onChange={(e) => setTimeoutSec(Number(e.target.value))}
                  className="font-mono tabular-nums"
                />
                <p className="text-[11px] text-[#6B7280] mt-1">
                  Enforced across subprocess Win32 Job Object boundaries
                </p>
              </div>

              <div>
                <label className="block text-[#D1D5DB] font-medium mb-1">
                  Default Task Cloud Budget (USD)
                </label>
                <Input
                  type="number"
                  step="0.10"
                  min={0}
                  value={budgetUsd}
                  onChange={(e) => setBudgetUsd(Number(e.target.value))}
                  className="font-mono tabular-nums"
                />
                <p className="text-[11px] text-[#6B7280] mt-1">
                  Soft/hard spend ceiling for cloud Gemini API invocations
                </p>
              </div>
            </div>

            <div className="pt-2">
              <SwitchToggle
                checked={requireMergeApproval}
                onChange={setRequireMergeApproval}
                title="Require Human Approval Before Merging Isolated Worktree Changes"
                description="Even after independent REVIEWER verification passes, patches stay isolated inside the task Git worktree until explicitly approved in the Approval Center."
              />
            </div>

            <div className="pt-3 border-t border-[#222530] flex justify-end">
              <Button type="submit" variant="primary">
                Save Guardrails
              </Button>
            </div>
          </form>
        </Surface>

        {/* Group 2: Containment Paths & Zero-Secret Security Posture */}
        <div className="xl:col-span-5 space-y-4">
          <Surface className="overflow-hidden">
            <SurfaceHeader
              title="Workspace Containment Paths"
              subtitle="Read-only host directories enforced by WorkspacePathGuard"
            />
            {paths ? (
              <div className="p-4 space-y-3 text-xs font-mono">
                <div className="rounded-md bg-[#14161D] border border-[#222530] p-3 space-y-1">
                  <div className="text-[10px] uppercase tracking-wider text-[#6B7280]">
                    Repository Root
                  </div>
                  <div className="text-[#F3F4F6] break-all">
                    {normalizeWindowsPath(paths.repo_root)}
                  </div>
                </div>
                <div className="rounded-md bg-[#14161D] border border-[#222530] p-3 space-y-1">
                  <div className="text-[10px] uppercase tracking-wider text-[#6B7280]">
                    Isolated Git Worktrees
                  </div>
                  <div className="text-[#C4B5FD] break-all">
                    {normalizeWindowsPath(paths.workspaces_dir)}
                  </div>
                </div>
                <div className="rounded-md bg-[#14161D] border border-[#222530] p-3 space-y-1">
                  <div className="text-[10px] uppercase tracking-wider text-[#6B7280]">
                    Immutable Artifact Store
                  </div>
                  <div className="text-[#D1D5DB] break-all">
                    {normalizeWindowsPath(paths.artifacts_dir)}
                  </div>
                </div>
              </div>
            ) : (
              <div className="p-4 text-xs font-mono text-[#6B7280]">
                Loading server containment configuration...
              </div>
            )}
          </Surface>

          <Surface className="p-4 space-y-2.5 text-xs">
            <div className="flex items-center gap-2 font-mono uppercase tracking-wider text-[#C4B5FD]">
              <ShieldLockIcon className="w-4 h-4" />
              <span>Security &amp; Secret Invariants</span>
            </div>
            <ul className="space-y-2 text-[#9CA3AF] leading-relaxed">
              <li>
                <strong className="text-[#F3F4F6]">
                  Zero Client Key Exposure:
                </strong>{" "}
                <code className="font-mono">GEMINI_API_KEY</code> and internal
                service HMAC tokens are read exclusively from server-side
                environment variables and never transmitted to the browser.
              </li>
              <li>
                <strong className="text-[#F3F4F6]">
                  Win32 Job Object Containment:
                </strong>{" "}
                Tool subprocesses run inside bounded Windows Job Objects with
                kill-on-close process-tree termination.
              </li>
              <li>
                <strong className="text-[#F3F4F6]">
                  Immutable Role Separation:
                </strong>{" "}
                Agents cannot escalate their own tool allowlists or bypass human
                approval gates.
              </li>
            </ul>
          </Surface>
        </div>
      </div>
    </div>
  );
}
