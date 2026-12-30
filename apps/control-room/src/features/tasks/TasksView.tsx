import { useEffect, useState } from "react";
import {
  StatusBadge,
  formatRelativeTime,
} from "../../components/StatusBadge";
import {
  GitBranchIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  TasksIcon,
} from "../../components/ui/Icons";
import {
  Button,
  EmptyState,
  Input,
  PageHeader,
  SegmentedTabs,
  Select,
  Surface,
  SurfaceHeader,
} from "../../components/ui/Primitives";
import { apiClient } from "../../services/apiClient";
import { useControlRoom } from "../../stores/controlRoomStore";
import type { ReviewerFinding, TaskDetail } from "../../types/api";
import { ExecutionInspector } from "./ExecutionInspector";
import { TaskArtifactsPanel } from "./TaskArtifactsPanel";
import { TaskPipelineStepper } from "./TaskPipelineStepper";

type WorkspaceTab = "inspector" | "artifacts";

export function TasksView() {
  const { state, dispatch, refreshAll } = useControlRoom();
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [activeTab, setActiveTab] = useState<WorkspaceTab>("inspector");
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
        (t.builder_agent_id || "").toLowerCase().includes(q) ||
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

  const inspectorEventCount = detail
    ? detail.attempts.length +
      detail.messages.length +
      detail.tool_executions.length +
      detail.model_requests.length +
      detail.approvals.length
    : 0;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="03 · Worktree Pipeline & Collaboration"
        title="Tasks & Execution Inspector"
        subtitle="Track task lifecycles across the five-stage specialist pipeline, trace chronological agent collaboration, inspect unified git diffs, and control retries or rollbacks."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-56 sm:w-64">
              <Input
                type="text"
                leftIcon={<SearchIcon className="w-3.5 h-3.5" />}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search title, ID, branch, @agent..."
              />
            </div>
            <div className="w-44">
              <Select
                aria-label="Filter tasks by status"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
              >
                <option value="all">All Statuses ({state.tasks.length})</option>
                <option value="queued">Queued</option>
                <option value="building">Building</option>
                <option value="reviewing">Reviewing</option>
                <option value="awaiting_approval">Awaiting Approval</option>
                <option value="completed">Completed</option>
                <option value="failed">Failed</option>
                <option value="cancelled">Cancelled</option>
              </Select>
            </div>
            <Button
              variant="secondary"
              size="sm"
              icon={<PlusIcon className="w-3.5 h-3.5" />}
              onClick={() =>
                dispatch({ type: "SET_CREATE_TASK_OPEN", open: true })
              }
            >
              New Task
            </Button>
          </div>
        }
      />

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        {/* Left Master Task Queue */}
        <Surface className="xl:col-span-4 overflow-hidden">
          <SurfaceHeader
            title={`Task Queue (${filteredTasks.length})`}
            subtitle="Authoritative SQLite task records"
          />
          <div className="max-h-[75vh] overflow-y-auto divide-y divide-[#222530]/70">
            {filteredTasks.length === 0 ? (
              <EmptyState
                icon={<TasksIcon className="w-5 h-5" />}
                title="No Matching Tasks"
                description="Clear your search filter or dispatch a new engineering task."
              />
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
                    className={`relative w-full text-left p-3.5 transition-colors cursor-pointer space-y-2 ${
                      selected
                        ? "bg-[#14161D]"
                        : "hover:bg-[#14161D]/60"
                    }`}
                  >
                    {selected && (
                      <span
                        aria-hidden="true"
                        className="absolute left-0 top-2 bottom-2 w-[3px] rounded-r bg-[#8B5CF6]"
                      />
                    )}
                    <div className="flex items-start justify-between gap-2.5">
                      <span className="text-xs font-semibold text-[#F3F4F6] line-clamp-2 leading-snug">
                        {t.title}
                      </span>
                      <StatusBadge status={t.status} />
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-[#6B7280]">
                      <span className="truncate">
                        <span className="text-[#C4B5FD]">
                          @{t.builder_agent_id || "builder"}
                        </span>
                        {" -> "}
                        <span className="text-[#A78BFA]">
                          @{t.reviewer_agent_id || "reviewer"}
                        </span>{" "}
                        · r{t.current_revision}/{t.max_revisions}
                      </span>
                      <span className="shrink-0 whitespace-nowrap tabular-nums">
                        {formatRelativeTime(t.created_at)}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </Surface>

        {/* Right Detail & Execution Inspector */}
        <div className="xl:col-span-8 space-y-4 min-w-0">
          {!detail ? (
            <Surface>
              <EmptyState
                icon={<TasksIcon className="w-5 h-5" />}
                title="Select a Task to Inspect"
                description="Choose a task from the queue or submit a new assignment to inspect its five-stage pipeline, chronological agent collaboration, and unified git diffs."
              />
            </Surface>
          ) : (
            <>
              {/* Task Lifecycle & Five-Stage Pipeline Card */}
              <Surface className="p-4 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1.5 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-base font-semibold text-[#F3F4F6]">
                        {detail.task.title}
                      </h2>
                      <StatusBadge status={detail.task.status} />
                      <StatusBadge status={detail.task.privacy_level} />
                      {detail.task.task_mode &&
                        detail.task.task_mode !== "workspace_mutation" && (
                          <StatusBadge status={detail.task.task_mode} />
                        )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono text-[#6B7280]">
                      <span>id: {detail.task.id}</span>
                      <span className="inline-flex items-center gap-1 text-[#9CA3AF]">
                        <GitBranchIcon className="w-3 h-3 text-[#A78BFA]" />
                        {detail.task.git_branch_name || "worktree-pending"}
                      </span>
                      <span>
                        pair:{" "}
                        <span className="text-[#C4B5FD]">
                          @{detail.task.builder_agent_id || "builder"}
                        </span>{" "}
                        &rarr;{" "}
                        <span className="text-[#A78BFA]">
                          @{detail.task.reviewer_agent_id || "reviewer"}
                        </span>
                      </span>
                      <span className="tabular-nums">
                        spend: ${detail.task.spent_est_usd.toFixed(4)}
                      </span>
                    </div>
                  </div>

                  {/* Lifecycle Controls */}
                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {["failed", "cancelled"].includes(detail.task.status) && (
                      <Button
                        variant="primary"
                        size="xs"
                        icon={<RefreshIcon className="w-3 h-3" />}
                        disabled={actionBusy}
                        onClick={() => void runTaskAction(apiClient.retryTask)}
                      >
                        Retry Task
                      </Button>
                    )}
                    {!["completed", "failed", "cancelled", "paused"].includes(
                      detail.task.status
                    ) && (
                      <Button
                        variant="secondary"
                        size="xs"
                        disabled={actionBusy}
                        onClick={() => void runTaskAction(apiClient.pauseTask)}
                      >
                        Pause
                      </Button>
                    )}
                    {detail.task.status === "paused" && (
                      <Button
                        variant="success"
                        size="xs"
                        disabled={actionBusy}
                        onClick={() => void runTaskAction(apiClient.resumeTask)}
                      >
                        Resume
                      </Button>
                    )}
                    {!["completed", "failed", "cancelled"].includes(
                      detail.task.status
                    ) && (
                      <Button
                        variant="danger"
                        size="xs"
                        disabled={actionBusy}
                        onClick={() => void runTaskAction(apiClient.cancelTask)}
                      >
                        Cancel
                      </Button>
                    )}
                    {detail.task.isolated_worktree_path &&
                      !["building", "reviewing"].includes(
                        detail.task.status
                      ) && (
                        <Button
                          variant="warning"
                          size="xs"
                          disabled={actionBusy}
                          onClick={() =>
                            void runTaskAction(apiClient.rollbackTask)
                          }
                        >
                          Rollback Worktree
                        </Button>
                      )}
                  </div>
                </div>

                {actionError && (
                  <div className="rounded-md border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-2 text-xs text-[#FCA5A5]">
                    {actionError}
                  </div>
                )}

                {detail.task.matched_score_summary && (
                  <div className="rounded-md border border-[#8B5CF6]/35 bg-[#8B5CF6]/10 px-3 py-2 text-[11px] font-mono text-[#DDD6FE]">
                    Capability Matcher: {detail.task.matched_score_summary}
                  </div>
                )}

                <p className="text-xs text-[#D1D5DB] whitespace-pre-line leading-relaxed">
                  {detail.task.description}
                </p>

                {/* Non-Truncating 5-Stage Pipeline */}
                <TaskPipelineStepper task={detail.task} />

                {detail.task.failure_message && (
                  <div className="rounded-md border border-[#EF4444]/40 bg-[#EF4444]/10 p-3 text-xs text-[#FCA5A5]">
                    <span className="font-mono font-semibold">
                      [{detail.task.failure_code || "FAILED"}]
                    </span>{" "}
                    {detail.task.failure_message}
                  </div>
                )}

                {/* Acceptance Criteria Verification Matrix */}
                <div className="pt-3 border-t border-[#222530] space-y-2">
                  <div className="text-[11px] font-mono uppercase tracking-wider text-[#6B7280]">
                    Explicit Acceptance Criteria (
                    {detail.task.acceptance_criteria.length})
                  </div>
                  <div className="space-y-1.5">
                    {detail.task.acceptance_criteria.map((crit, idx) => {
                      const verif = criteriaVerifications.find(
                        (c) => c.criterion_index === idx
                      );
                      return (
                        <div
                          key={idx}
                          className="rounded-md border border-[#222530] bg-[#14161D] px-3 py-2 text-xs flex items-start justify-between gap-3"
                        >
                          <div className="min-w-0">
                            <div className="text-[#F3F4F6]">
                              <span className="font-mono text-[#A78BFA] mr-2">
                                #{idx + 1}
                              </span>
                              {crit}
                            </div>
                            {verif?.evidence && (
                              <div className="text-[11px] font-mono text-[#9CA3AF] mt-1">
                                Verification evidence: {verif.evidence}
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
              </Surface>

              {/* Workspace Switcher: Execution Inspector vs Artifacts & Diffs */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <SegmentedTabs<WorkspaceTab>
                  active={activeTab}
                  onChange={setActiveTab}
                  tabs={[
                    {
                      id: "inspector",
                      label: "Execution Inspector",
                      count: inspectorEventCount,
                    },
                    {
                      id: "artifacts",
                      label: "Artifacts & Unified Diffs",
                      count: detail.artifacts.length,
                    },
                  ]}
                />
                <span className="text-[11px] font-mono text-[#6B7280] tabular-nums">
                  {detail.attempts.length} runs · {detail.tool_executions.length}{" "}
                  tools · {detail.model_requests.length} LLM calls
                </span>
              </div>

              {activeTab === "inspector" ? (
                <ExecutionInspector detail={detail} />
              ) : (
                <TaskArtifactsPanel
                  artifacts={detail.artifacts}
                  selectedArtifactId={selectedArtifactId}
                  onSelectArtifact={setSelectedArtifactId}
                  artifactContent={artifactContent}
                  latestFindings={latestFindings}
                />
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
