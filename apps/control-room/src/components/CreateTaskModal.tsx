import { useEffect, useState, type FormEvent } from "react";
import { AlertTriangleIcon, CloseIcon, ShieldLockIcon } from "./ui/Icons";
import { Button, Input, Select, Textarea } from "./ui/Primitives";
import { apiClient } from "../services/apiClient";
import { useControlRoom } from "../stores/controlRoomStore";
import type { ComplexityHint, PrivacyLevel } from "../types/api";

export function CreateTaskModal() {
  const { state, dispatch } = useControlRoom();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [criteriaLines, setCriteriaLines] = useState(
    "All new functions include unit tests and pass test execution\nZero regressions in existing workspace checks"
  );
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

  if (!state.isCreateTaskOpen) return null;

  const effectiveWorkspace = workspacePath.trim() || state.defaultWorkspacePath;
  const privacyConflict =
    privacyLevel === "restricted_local" && preferredProvider === "gemini";

  const builderCandidates =
    state.agents.filter((a) => a.role === "BUILDER").length > 0
      ? state.agents.filter((a) => a.role === "BUILDER")
      : [{ id: "builder", display_name: "Builder Agent", role: "BUILDER" }];

  const reviewerCandidates =
    state.agents.filter((a) => a.role !== "BUILDER").length > 0
      ? state.agents.filter((a) => a.role !== "BUILDER")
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
          builder_agent_id: builderAgentId,
          reviewer_agent_id: reviewerAgentId,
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
              Isolated Worktree Dispatch
            </div>
            <h2 className="text-sm font-semibold text-[#F3F4F6] mt-0.5">
              Assign Engineering Task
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
          className="p-5 space-y-4 max-h-[82vh] overflow-y-auto"
        >
          {error && (
            <div className="rounded-md border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-2 text-xs text-[#FCA5A5] flex items-center gap-2">
              <AlertTriangleIcon className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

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
                placeholder="e.g., Implement token-bucket rate limiter module with unit tests"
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
                placeholder="Describe exact requirements, target modules, edge cases, and architectural constraints..."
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
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1 border-t border-[#222530]">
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

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#D1D5DB] mb-1">
                Implementation Agent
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
              disabled={submitting || privacyConflict}
            >
              {submitting ? "Dispatching..." : "Submit Task"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
