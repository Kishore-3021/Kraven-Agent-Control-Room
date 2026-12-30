import { useEffect, useState, type FormEvent } from "react";
import { AlertTriangleIcon, CloseIcon, ShieldLockIcon } from "./ui/Icons";
import { Button, Input, Select, Textarea } from "./ui/Primitives";
import { apiClient } from "../services/apiClient";
import { useControlRoom } from "../stores/controlRoomStore";
import type {
  AssignmentMode,
  CapabilityMatchResult,
  ComplexityHint,
  PrivacyLevel,
  TaskMode,
} from "../types/api";

export function CreateTaskModal() {
  const { state, dispatch } = useControlRoom();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [criteriaLines, setCriteriaLines] = useState(
    "All deliverables or code changes satisfy acceptance checks with concrete evidence\nZero regressions in existing workspace verification"
  );
  const [taskMode, setTaskMode] = useState<TaskMode>("workspace_mutation");
  const [assignmentMode, setAssignmentMode] =
    useState<AssignmentMode>("manual");
  const [requiredCapsText, setRequiredCapsText] = useState("");
  const [matchPreview, setMatchPreview] =
    useState<CapabilityMatchResult | null>(null);
  const [workspacePath, setWorkspacePath] = useState("");
  const [privacyLevel, setPrivacyLevel] = useState<PrivacyLevel>("internal");
  const [complexityHint, setComplexityHint] =
    useState<ComplexityHint>("standard");
  const [preferredProvider, setPreferredProvider] = useState<
    "auto" | "gemini" | "ollama"
  >("auto");
  const [preferredModel, setPreferredModel] = useState("");
  const [builderAgentId, setBuilderAgentId] = useState("builder");
  const [reviewerAgentId, setReviewerAgentId] = useState("reviewer");
  const [maxRevisions, setMaxRevisions] = useState(2);
  const [budgetUsd, setBudgetUsd] = useState("1.00");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!state.isCreateTaskOpen) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        dispatch({ type: "SET_CREATE_TASK_OPEN", open: false });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [state.isCreateTaskOpen, dispatch]);

  useEffect(() => {
    if (!state.isCreateTaskOpen || assignmentMode !== "capability_auto") {
      setMatchPreview(null);
      return;
    }
    const timer = setTimeout(() => {
      const caps = requiredCapsText
        .split(",")
        .map((c) => c.trim().toLowerCase())
        .filter(Boolean);
      apiClient
        .previewCapabilityMatch({
          task_mode: taskMode,
          required_capabilities: caps,
          privacy_level: privacyLevel,
          text_hint: `${title} ${description}`,
        })
        .then(setMatchPreview)
        .catch(() => setMatchPreview(null));
    }, 250);
    return () => clearTimeout(timer);
  }, [
    assignmentMode,
    description,
    privacyLevel,
    requiredCapsText,
    state.isCreateTaskOpen,
    taskMode,
    title,
  ]);

  if (!state.isCreateTaskOpen) return null;

  const effectiveWorkspace = workspacePath.trim() || state.defaultWorkspacePath;
  const privacyConflict =
    privacyLevel === "restricted_local" && preferredProvider === "gemini";

  const enabledAgents = state.agents.filter((a) => a.enabled !== false);

  const primaryPool = enabledAgents.filter((a) => {
    const mode = a.execution_mode || (a.role === "BUILDER" ? "worktree_mutation" : "readonly_audit");
    if (taskMode === "workspace_mutation") return mode === "worktree_mutation";
    if (taskMode === "deliverable_artifact") return mode === "deliverable_artifact";
    return true;
  });

  const noDeliverableSpecialists =
    taskMode === "deliverable_artifact" && primaryPool.length === 0;
  const builderCandidates =
    primaryPool.length > 0
      ? primaryPool
      : taskMode === "deliverable_artifact"
        ? []
        : [{ id: "builder", display_name: "Builder Agent", role: "BUILDER" }];

  const verifierPool = enabledAgents.filter(
    (a) =>
      (a.engine_class === "independent_auditor" || a.role !== "BUILDER") &&
      a.id !== builderAgentId
  );

  const reviewerCandidates =
    verifierPool.length > 0
      ? verifierPool
      : [{ id: "reviewer", display_name: "Reviewer Agent", role: "REVIEWER" }];

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    const criteria = criteriaLines
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);

    if (title.trim().length < 3) {
      setError("Title must be at least 3 characters.");
      return;
    }
    if (description.trim().length < 10) {
      setError("Description must be at least 10 characters.");
      return;
    }
    if (criteria.length === 0) {
      setError("Provide at least one explicit acceptance criterion.");
      return;
    }
    if (privacyConflict) {
      setError(
        "restricted_local privacy classification forbids routing to cloud Gemini."
      );
      return;
    }

    setSubmitting(true);
    try {
      const idemKey = `ui-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
      const caps = requiredCapsText
        .split(",")
        .map((c) => c.trim().toLowerCase())
        .filter(Boolean);
      const created = await apiClient.createTask(
        {
          title: title.trim(),
          description: description.trim(),
          acceptance_criteria: criteria,
          target_workspace_path: effectiveWorkspace,
          privacy_level: privacyLevel,
          complexity_hint: complexityHint,
          preferred_provider: preferredProvider,
          preferred_model: preferredModel.trim() || null,
          task_mode: taskMode,
          assignment_mode: assignmentMode,
          required_capabilities: caps,
          builder_agent_id:
            assignmentMode === "capability_auto" ? "auto" : builderAgentId,
          reviewer_agent_id:
            assignmentMode === "capability_auto" ? "auto" : reviewerAgentId,
          max_revisions: maxRevisions,
          budget_usd: budgetUsd ? Number(budgetUsd) : null,
        },
        idemKey
      );
      dispatch({ type: "UPSERT_TASK", task: created });
      dispatch({ type: "SET_CREATE_TASK_OPEN", open: false });
      dispatch({ type: "NAVIGATE", section: "tasks", taskId: created.id });
      setTitle("");
      setDescription("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create task");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-[2px] p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Assign New Engineering Task"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          dispatch({ type: "SET_CREATE_TASK_OPEN", open: false });
        }
      }}
    >
      <div className="w-full max-w-2xl rounded-xl border border-[#2F3342] bg-[#0E0F13] shadow-2xl overflow-hidden">
        {/* Modal Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#222530] bg-[#14161D]">
          <div>
            <div className="text-[10px] font-mono uppercase tracking-[0.14em] text-[#A78BFA]">
              Multi-Specialist Workforce Dispatch
            </div>
            <h2 className="text-sm font-semibold text-[#F3F4F6] mt-0.5">
              Assign Engineering or Specialist Task
            </h2>
          </div>
          <button
            type="button"
            onClick={() => dispatch({ type: "SET_CREATE_TASK_OPEN", open: false })}
            className="inline-flex items-center gap-1.5 text-[11px] font-mono text-[#9CA3AF] hover:text-[#F3F4F6] px-2 py-1 rounded-md border border-[#2F3342] bg-[#0E0F13] cursor-pointer"
          >
            <span>ESC</span>
            <CloseIcon className="w-3.5 h-3.5" />
          </button>
        </div>

        <form
          onSubmit={handleSubmit}
          className="p-5 space-y-4 max-h-[84vh] overflow-y-auto"
        >
          {error && (
            <div className="rounded-md border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-2 text-xs text-[#FCA5A5] flex items-center gap-2">
              <AlertTriangleIcon className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Task Execution Mode Selector (Pill Tabs — preserves combobox order!) */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {[
              {
                id: "workspace_mutation" as TaskMode,
                title: "Code / Worktree",
                desc: "Isolated Git branch & diff",
              },
              {
                id: "deliverable_artifact" as TaskMode,
                title: "Deliverable Report",
                desc: "Research, Data, PRD, UX, Plan",
              },
              {
                id: "readonly_audit" as TaskMode,
                title: "Read-Only Audit",
                desc: "Security, A11y, SRE inspection",
              },
            ].map((m) => {
              const active = taskMode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setTaskMode(m.id)}
                  className={`text-left rounded-lg border px-3 py-2 transition-colors cursor-pointer ${
                    active
                      ? "border-[#8B5CF6] bg-[#8B5CF6]/14 text-[#F3F4F6]"
                      : "border-[#222530] bg-[#14161D] text-[#9CA3AF] hover:border-[#2F3342]"
                  }`}
                >
                  <div className="text-xs font-semibold">{m.title}</div>
                  <div className="text-[10px] font-mono text-[#6B7280] mt-0.5">
                    {m.desc}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Task Definition */}
          <div className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-[#D1D5DB] mb-1">
                Task Title
              </label>
              <Input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., Audit authentication endpoints or implement rate limiter"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#D1D5DB] mb-1">
                Requirements &amp; Technical Context
              </label>
              <Textarea
                rows={3}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Describe exact requirements, target files/datasets, constraints, and expected deliverable..."
                required
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#D1D5DB] mb-1">
                Explicit Acceptance Criteria{" "}
                <span className="text-[#6B7280] font-normal">
                  (one verifiable criterion per line)
                </span>
              </label>
              <Textarea
                rows={2}
                value={criteriaLines}
                onChange={(e) => setCriteriaLines(e.target.value)}
                className="font-mono text-[11px]"
                required
              />
            </div>
          </div>

          {/* Workspace & Privacy Classification */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-[#222530]">
            <div>
              <label className="block text-xs font-medium text-[#D1D5DB] mb-1">
                Target Workspace Path
              </label>
              <Input
                type="text"
                value={workspacePath}
                onChange={(e) => setWorkspacePath(e.target.value)}
                placeholder={state.defaultWorkspacePath || "x:\\Multi agents"}
                className="font-mono"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#D1D5DB] mb-1">
                Privacy Classification
              </label>
              <Select
                aria-label="Privacy Classification"
                value={privacyLevel}
                onChange={(e) =>
                  setPrivacyLevel(e.target.value as PrivacyLevel)
                }
              >
                <option value="internal">Internal (Hybrid Policy)</option>
                <option value="public">Public (Cloud + Local Eligible)</option>
                <option value="restricted_local">
                  Restricted Local (Pinned to Ollama · Cloud Blocked)
                </option>
              </Select>
            </div>
          </div>

          {/* Routing & Execution Bounds */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#D1D5DB] mb-1">
                Complexity
              </label>
              <Select
                aria-label="Complexity"
                value={complexityHint}
                onChange={(e) =>
                  setComplexityHint(e.target.value as ComplexityHint)
                }
              >
                <option value="lightweight">Lightweight</option>
                <option value="standard">Standard</option>
                <option value="complex">Complex</option>
              </Select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#D1D5DB] mb-1">
                Provider Override
              </label>
              <Select
                aria-label="Provider Override"
                value={preferredProvider}
                onChange={(e) =>
                  setPreferredProvider(
                    e.target.value as "auto" | "gemini" | "ollama"
                  )
                }
              >
                <option value="auto">Policy Auto</option>
                <option value="ollama">Local Ollama</option>
                <option value="gemini">Cloud Gemini</option>
              </Select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#D1D5DB] mb-1">
                Max Revisions (0–5)
              </label>
              <Input
                type="number"
                min={0}
                max={5}
                value={maxRevisions}
                onChange={(e) => setMaxRevisions(Number(e.target.value))}
                className="font-mono tabular-nums"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#D1D5DB] mb-1">
                Est. Budget (USD)
              </label>
              <Input
                type="number"
                step="0.10"
                min="0"
                value={budgetUsd}
                onChange={(e) => setBudgetUsd(e.target.value)}
                className="font-mono tabular-nums"
              />
            </div>
          </div>

          {/* Specialist Assignment Mode: Manual vs Capability Auto-Match */}
          <div className="pt-2 border-t border-[#222530] space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-[#D1D5DB]">
                Specialist Pairing Strategy
              </span>
              <div className="inline-flex rounded-md border border-[#222530] bg-[#14161D] p-0.5 text-[11px] font-mono">
                <button
                  type="button"
                  onClick={() => setAssignmentMode("manual")}
                  className={`px-2.5 py-1 rounded cursor-pointer ${
                    assignmentMode === "manual"
                      ? "bg-[#8B5CF6]/20 text-[#DDD6FE]"
                      : "text-[#9CA3AF]"
                  }`}
                >
                  Manual Pairing
                </button>
                <button
                  type="button"
                  onClick={() => setAssignmentMode("capability_auto")}
                  className={`px-2.5 py-1 rounded cursor-pointer ${
                    assignmentMode === "capability_auto"
                      ? "bg-[#8B5CF6]/20 text-[#DDD6FE]"
                      : "text-[#9CA3AF]"
                  }`}
                >
                  Capability Auto-Match
                </button>
              </div>
            </div>

            {assignmentMode === "capability_auto" ? (
              <div className="space-y-2">
                <Input
                  type="text"
                  value={requiredCapsText}
                  onChange={(e) => setRequiredCapsText(e.target.value)}
                  placeholder="Optional capability tags (e.g., security_audit, data_analysis, ui_ux) — or auto-inferred from title"
                  className="font-mono"
                />
                {matchPreview && (
                  <div className="rounded-md border border-[#8B5CF6]/35 bg-[#8B5CF6]/10 px-3 py-2 text-[11px] font-mono text-[#DDD6FE]">
                    {matchPreview.summary}
                  </div>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#D1D5DB] mb-1">
                    Primary Specialist
                  </label>
                  <Select
                    aria-label="Assigned Implementation Agent"
                    value={builderAgentId}
                    onChange={(e) => setBuilderAgentId(e.target.value)}
                  >
                    {builderCandidates.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.display_name} (@{a.id} · {a.role})
                      </option>
                    ))}
                  </Select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#D1D5DB] mb-1">
                    Independent Verifier
                  </label>
                  <Select
                    aria-label="Assigned Independent Reviewer"
                    value={reviewerAgentId}
                    onChange={(e) => setReviewerAgentId(e.target.value)}
                  >
                    {reviewerCandidates.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.display_name} (@{a.id} · {a.role})
                      </option>
                    ))}
                  </Select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#D1D5DB] mb-1">
                    Model Override (Optional)
                  </label>
                  <Input
                    type="text"
                    value={preferredModel}
                    onChange={(e) => setPreferredModel(e.target.value)}
                    placeholder="e.g. qwen2.5-coder:7b"
                    className="font-mono"
                  />
                </div>
              </div>
            )}
          </div>

          {noDeliverableSpecialists && (
            <div className="rounded-md border border-[#F59E0B]/40 bg-[#F59E0B]/10 px-3.5 py-2.5 text-xs text-[#FCD34D]">
              No deliverable specialists are enabled. Activate a research, data,
              or advisory specialist in <strong>02 Agents</strong> (or use
              &ldquo;Activate 9-Domain Flagships&rdquo;) before submitting a
              Deliverable Report task.
            </div>
          )}

          {privacyConflict && (
            <div className="rounded-md border border-[#F59E0B]/40 bg-[#F59E0B]/10 px-3.5 py-2.5 text-xs text-[#FCD34D] flex items-start gap-2.5">
              <ShieldLockIcon className="w-4 h-4 shrink-0 mt-0.5" />
              <div>
                <strong>Privacy Gate Alert:</strong> Tasks classified as{" "}
                <code className="font-mono">restricted_local</code> cannot route
                to Cloud Gemini. Switch provider to Policy Auto / Local Ollama
                or change privacy classification.
              </div>
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-[#222530]">
            <Button
              variant="secondary"
              onClick={() =>
                dispatch({ type: "SET_CREATE_TASK_OPEN", open: false })
              }
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={submitting || privacyConflict || noDeliverableSpecialists}
            >
              {submitting ? "Dispatching..." : "Submit Task"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
