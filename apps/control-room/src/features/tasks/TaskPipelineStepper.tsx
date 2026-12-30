import { CheckCircleIcon, AlertTriangleIcon } from "../../components/ui/Icons";
import type { TaskSummary } from "../../types/api";

export function TaskPipelineStepper({ task }: { task: TaskSummary }) {
  const builderHandle = `@${task.builder_agent_id || "builder"}`;
  const reviewerHandle = `@${task.reviewer_agent_id || "reviewer"}`;

  const steps = [
    {
      code: "01",
      title: "Queued",
      meta: "Worktree init",
    },
    {
      code: "02",
      title: "Build",
      meta: builderHandle,
    },
    {
      code: "03",
      title: "Review",
      meta: reviewerHandle,
    },
    {
      code: "04",
      title: "Approval",
      meta: "Human gate",
    },
    {
      code: "05",
      title: "Complete",
      meta: `rev ${task.current_revision}/${task.max_revisions}`,
    },
  ];

  const statusOrder: Record<string, number> = {
    queued: 0,
    preparing_workspace: 1,
    building: 1,
    revision_requested: 1,
    paused: 1,
    reviewing: 2,
    awaiting_approval: 3,
    completed: 4,
  };

  const isFailedOrCancelled =
    task.status === "failed" || task.status === "cancelled";
  const currentIdx = statusOrder[task.status] ?? (isFailedOrCancelled ? 1 : 0);

  return (
    <div
      aria-label="Five-stage task execution pipeline"
      className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-5 gap-2"
    >
      {steps.map((step, idx) => {
        const isDone = task.status === "completed" || idx < currentIdx;
        const isActive =
          task.status !== "completed" &&
          !isFailedOrCancelled &&
          idx === currentIdx;
        const isFailedStep = isFailedOrCancelled && idx === currentIdx;

        let cardTone =
          "border-[#222530] bg-[#0B0C0F] text-[#6B7280]";
        if (isDone) {
          cardTone =
            "border-[#10B981]/35 bg-[#10B981]/8 text-[#D1D5DB]";
        } else if (isActive) {
          cardTone =
            "border-[#8B5CF6] bg-[#8B5CF6]/12 text-[#F3F4F6]";
        } else if (isFailedStep) {
          cardTone =
            "border-[#EF4444]/50 bg-[#EF4444]/10 text-[#FCA5A5]";
        }

        return (
          <div
            key={step.code}
            className={`rounded-md border px-3 py-2 flex flex-col justify-between gap-1 transition-colors ${cardTone}`}
          >
            <div className="flex items-center justify-between gap-1.5">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="text-[10px] font-mono text-[#6B7280] tabular-nums">
                  {step.code}
                </span>
                <span className="text-xs font-semibold truncate">
                  {step.title}
                </span>
              </div>
              {isDone && (
                <CheckCircleIcon className="w-3.5 h-3.5 text-[#34D399]" />
              )}
              {isActive && (
                <span className="h-2 w-2 rounded-full bg-[#A78BFA] animate-pulse shrink-0" />
              )}
              {isFailedStep && (
                <AlertTriangleIcon className="w-3.5 h-3.5 text-[#F87171]" />
              )}
            </div>
            <div
              className={`text-[11px] font-mono truncate ${
                isActive
                  ? "text-[#C4B5FD]"
                  : isDone
                    ? "text-[#9CA3AF]"
                    : "text-[#6B7280]"
              }`}
              title={step.meta}
            >
              {step.meta}
            </div>
          </div>
        );
      })}
    </div>
  );
}
