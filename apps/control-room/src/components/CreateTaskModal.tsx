import { useEffect, useState, type FormEvent } from "react";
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
  const [complexityHint, setComplexityHint] = useState<ComplexityHint>("standard");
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
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Assign New Engineering Task"
    >
      <div className="w-full max-w-2xl rounded-lg border border-[#2E3644] bg-[#111419] shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#232933] bg-[#141820]">
          <div>
            <h2 className="text-sm font-semibold text-[#E6EAF0]">
              Assign Engineering Task
            </h2>
            <p className="text-xs text-[#9BA4B4]">
              Dispatches bounded BUILDER &rarr; REVIEWER workflow inside an isolated Git worktree
            </p>
          </div>
          <button
            type="button"
            onClick={() => dispatch({ type: "SET_CREATE_TASK_OPEN", open: false })}
            className="text-xs font-mono text-[#9BA4B4] hover:text-[#E6EAF0] px-2 py-1 rounded border border-[#232933]"
          >
            ESC
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4 max-h-[82vh] overflow-y-auto">
          {error && (
            <div className="rounded border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-2 text-xs text-[#FCA5A5]">
              {error}
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-[#9BA4B4] mb-1">
              Task Title
            </label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g., Implement token-bucket rate limiter module with unit tests"
              className="w-full rounded border border-[#232933] bg-[#0B0D10] px-3 py-2 text-sm text-[#E6EAF0] focus:border-[#38BDF8] focus:outline-none"
              required
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-[#9BA4B4] mb-1">
              Requirements &amp; Technical Context
            </label>
            <textarea
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Describe exact requirements, files or modules involved, and constraints..."
              className="w-full rounded border border-[#232933] bg-[#0B0D10] px-3 py-2 text-sm text-[#E6EAF0] focus:border-[#38BDF8] focus:outline-none"
              required
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-[#9BA4B4] mb-1">
              Explicit Acceptance Criteria (one verifiable criterion per line)
            </label>
            <textarea
              rows={3}
              value={criteriaLines}
              onChange={(e) => setCriteriaLines(e.target.value)}
              className="w-full rounded border border-[#232933] bg-[#0B0D10] px-3 py-2 text-xs font-mono text-[#E6EAF0] focus:border-[#38BDF8] focus:outline-none"
              required
            />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#9BA4B4] mb-1">
                Target Workspace Path
              </label>
              <input
                type="text"
                value={workspacePath}
                onChange={(e) => setWorkspacePath(e.target.value)}
                placeholder={state.defaultWorkspacePath || "x:\\Multi agents"}
                className="w-full rounded border border-[#232933] bg-[#0B0D10] px-3 py-1.5 text-xs font-mono text-[#E6EAF0] focus:border-[#38BDF8] focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#9BA4B4] mb-1">
                Privacy Classification
              </label>
              <select
                value={privacyLevel}
                onChange={(e) => setPrivacyLevel(e.target.value as PrivacyLevel)}
                className="w-full rounded border border-[#232933] bg-[#0B0D10] px-3 py-1.5 text-xs text-[#E6EAF0] focus:border-[#38BDF8] focus:outline-none"
              >
                <option value="internal">Internal (Hybrid Policy)</option>
                <option value="public">Public (Cloud + Local Eligible)</option>
                <option value="restricted_local">
                  Restricted Local (Hard Pin to Ollama; Cloud Blocked)
                </option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#9BA4B4] mb-1">
                Complexity
              </label>
              <select
                value={complexityHint}
                onChange={(e) =>
                  setComplexityHint(e.target.value as ComplexityHint)
                }
                className="w-full rounded border border-[#232933] bg-[#0B0D10] px-2.5 py-1.5 text-xs text-[#E6EAF0]"
              >
                <option value="lightweight">Lightweight</option>
                <option value="standard">Standard</option>
                <option value="complex">Complex</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#9BA4B4] mb-1">
                Provider Override
              </label>
              <select
                value={preferredProvider}
                onChange={(e) =>
                  setPreferredProvider(
                    e.target.value as "auto" | "gemini" | "ollama"
                  )
                }
                className="w-full rounded border border-[#232933] bg-[#0B0D10] px-2.5 py-1.5 text-xs text-[#E6EAF0]"
              >
                <option value="auto">Policy Auto</option>
                <option value="ollama">Local Ollama</option>
                <option value="gemini">Cloud Gemini</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#9BA4B4] mb-1">
                Max Revisions (0-5)
              </label>
              <input
                type="number"
                min={0}
                max={5}
                value={maxRevisions}
                onChange={(e) => setMaxRevisions(Number(e.target.value))}
                className="w-full rounded border border-[#232933] bg-[#0B0D10] px-2.5 py-1.5 text-xs font-mono text-[#E6EAF0]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#9BA4B4] mb-1">
                Est. Budget (USD)
              </label>
              <input
                type="number"
                step="0.10"
                min="0"
                value={budgetUsd}
                onChange={(e) => setBudgetUsd(e.target.value)}
                className="w-full rounded border border-[#232933] bg-[#0B0D10] px-2.5 py-1.5 text-xs font-mono text-[#E6EAF0]"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#9BA4B4] mb-1">
              Optional Model Name Override
            </label>
            <input
              type="text"
              value={preferredModel}
              onChange={(e) => setPreferredModel(e.target.value)}
              placeholder="Leave blank to use policy model (e.g. qwen2.5-coder:7b or gemini-2.5-pro)"
              className="w-full rounded border border-[#232933] bg-[#0B0D10] px-3 py-1.5 text-xs font-mono text-[#E6EAF0]"
            />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#9BA4B4] mb-1">
                Assigned Implementation Agent (BUILDER)
              </label>
              <select
                aria-label="Assigned Implementation Agent"
                value={builderAgentId}
                onChange={(e) => setBuilderAgentId(e.target.value)}
                className="w-full rounded border border-[#232933] bg-[#0B0D10] px-2.5 py-1.5 text-xs text-[#E6EAF0]"
              >
                {(state.agents.filter((a) => a.role === "BUILDER").length > 0
                  ? state.agents.filter((a) => a.role === "BUILDER")
                  : [{ id: "builder", display_name: "Builder Agent", role: "BUILDER" }]
                ).map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.display_name} ({a.id})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#9BA4B4] mb-1">
                Assigned Independent Reviewer / Specialist
              </label>
              <select
                aria-label="Assigned Independent Reviewer"
                value={reviewerAgentId}
                onChange={(e) => setReviewerAgentId(e.target.value)}
                className="w-full rounded border border-[#232933] bg-[#0B0D10] px-2.5 py-1.5 text-xs text-[#E6EAF0]"
              >
                {(state.agents.filter((a) => a.role !== "BUILDER").length > 0
                  ? state.agents.filter((a) => a.role !== "BUILDER")
                  : [{ id: "reviewer", display_name: "Reviewer Agent", role: "REVIEWER" }]
                ).map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.display_name} [{a.role}]
                  </option>
                ))}
              </select>
            </div>
          </div>

          {privacyConflict && (
            <div className="rounded border border-[#F59E0B]/40 bg-[#F59E0B]/10 px-3 py-2 text-xs text-[#FCD34D]">
              Privacy Gate Alert: Tasks marked <code>restricted_local</code> cannot route to Cloud Gemini. Switch provider to Auto/Ollama or change privacy level.
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-[#232933]">
            <button
              type="button"
              onClick={() => dispatch({ type: "SET_CREATE_TASK_OPEN", open: false })}
              className="px-3.5 py-1.5 rounded border border-[#2E3644] text-xs text-[#9BA4B4] hover:text-[#E6EAF0]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || privacyConflict}
              className="px-4 py-1.5 rounded bg-[#38BDF8] text-[#0B0D10] font-semibold text-xs hover:bg-[#7DD3FC] disabled:opacity-40 cursor-pointer"
            >
              {submitting ? "Submitting..." : "Submit Task"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
