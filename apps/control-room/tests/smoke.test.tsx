import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ControlRoomWorkspace } from "../src/App";
import { normalizeWindowsPath } from "../src/components/ui/Primitives";
import { ExecutionInspector } from "../src/features/tasks/ExecutionInspector";
import { TaskPipelineStepper } from "../src/features/tasks/TaskPipelineStepper";
import {
  ControlRoomProvider,
  controlRoomReducer,
  initialControlRoomState,
} from "../src/stores/controlRoomStore";
import type { EventEnvelope, TaskDetail, TaskSummary } from "../src/types/api";

const SAMPLE_TASK: TaskSummary = {
  id: "tsk_kraven_01",
  title: "Harden SQL query builder with parameterized bindings",
  description: "Replace raw string interpolation with SQLx bind parameters.",
  acceptance_criteria: ["All unit tests pass", "Zero SQLi findings"],
  status: "reviewing",
  assigned_agent_id: "security-auditor",
  builder_agent_id: "builder",
  reviewer_agent_id: "security-auditor",
  privacy_level: "internal",
  complexity_hint: "standard",
  preferred_provider: "auto",
  preferred_model: null,
  target_workspace_path: "X:\\Multi agents",
  isolated_worktree_path: "X:\\Multi agents\\data\\workspaces\\tsk_kraven_01",
  git_branch_name: "agent/tsk_kraven_01",
  base_commit_sha: "a176d87",
  is_git_worktree: true,
  current_revision: 1,
  max_revisions: 2,
  max_turns_per_attempt: 12,
  timeout_seconds: 300,
  budget_usd: 1.0,
  spent_est_usd: 0,
  correlation_id: "cor_kraven_01",
  failure_code: null,
  failure_message: null,
  final_summary: null,
  created_at: "2026-12-26T21:00:00Z",
  updated_at: "2026-12-26T21:05:00Z",
  started_at: "2026-12-26T21:00:05Z",
  completed_at: null,
};

describe("KRAVEN Operations Console", () => {
  it("renders all 9 main navigation sections, KRAVEN identity, and guarded emergency stop", () => {
    render(
      <ControlRoomProvider disableAutoConnect>
        <ControlRoomWorkspace />
      </ControlRoomProvider>
    );

    const expectedSections = [
      "Overview",
      "Agents",
      "Tasks",
      "Activity",
      "Models",
      "Memory",
      "Analytics",
      "Approvals",
      "Settings",
    ];

    const nav = screen.getByRole("navigation", { name: /Main Navigation/i });
    for (const label of expectedSections) {
      expect(
        within(nav).getByRole("button", { name: new RegExp(label, "i") })
      ).toBeInTheDocument();
    }

    // Guarded 2-step Emergency Stop confirmation
    fireEvent.click(screen.getByRole("button", { name: /Emergency Stop/i }));
    expect(
      screen.getByRole("button", { name: /Confirm Halt/i })
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Abort/i }));
    expect(
      screen.getByRole("button", { name: /Emergency Stop/i })
    ).toBeInTheDocument();

    fireEvent.click(within(nav).getByRole("button", { name: /02 Agents/i }));
    expect(
      screen.getByRole("tab", { name: /9-Domain Specialist Catalogue/i })
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: /\+ Register Specialist Agent/i })
    );
    expect(
      screen.getByText(/Register New Specialist Agent/i)
    ).toBeInTheDocument();

    fireEvent.click(within(nav).getByRole("button", { name: /07 Analytics/i }));
    expect(
      screen.getByText(/Safe Workflow Evaluation Benchmark Suite/i)
    ).toBeInTheDocument();

    fireEvent.click(within(nav).getByRole("button", { name: /08 Approvals/i }));
    expect(
      screen.getByText(/Human-in-the-Loop Approval Center/i)
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /\+ Assign Task/i }));
    expect(
      screen.getByRole("dialog", { name: /Assign New Engineering Task/i })
    ).toBeInTheDocument();
  });

  it("blocks restricted_local + gemini privacy conflict in task assignment modal", () => {
    render(
      <ControlRoomProvider disableAutoConnect>
        <ControlRoomWorkspace />
      </ControlRoomProvider>
    );

    fireEvent.click(screen.getByRole("button", { name: /\+ Assign Task/i }));
    const selects = screen.getAllByRole("combobox");
    fireEvent.change(selects[0], { target: { value: "restricted_local" } });
    fireEvent.change(selects[2], { target: { value: "gemini" } });

    expect(screen.getByText(/Privacy Gate Alert/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Submit Task/i })).toBeDisabled();
  });

  it("renders non-truncated 5-stage specialist pipeline and chronological ExecutionInspector", () => {
    const detail: TaskDetail = {
      task: SAMPLE_TASK,
      attempts: [
        {
          id: "att_build_0",
          task_id: SAMPLE_TASK.id,
          phase: "build",
          revision_number: 0,
          attempt_number: 1,
          provider: "ollama",
          model_name: "qwen2.5-coder:7b",
          routing_reason: "Local coding rule",
          status: "succeeded",
          turn_count: 3,
          decision_summary: "Implemented parameterized query helper.",
          report: null,
          error_code: null,
          error_message: null,
          started_at: "2026-12-26T21:00:10Z",
          ended_at: "2026-12-26T21:01:00Z",
        },
        {
          id: "att_rev_0",
          task_id: SAMPLE_TASK.id,
          phase: "review",
          revision_number: 0,
          attempt_number: 2,
          provider: "ollama",
          model_name: "qwen3.5:4b",
          status: "changes_requested",
          turn_count: 2,
          decision_summary: "Found unvalidated limit clause.",
          report: {
            findings: [
              {
                id: "SEC-01",
                severity: "major",
                category: "security",
                title: "Unbounded LIMIT parameter",
                description: "Limit parameter is not clamped.",
                evidence: {
                  file_path: "src/query.py",
                  line_start: 18,
                  snippet_or_output: "LIMIT {limit}",
                },
                impact: "Potential DoS query load",
                recommended_correction: "Clamp limit between 1 and 500",
                verification_method: "Run pytest tests/test_query.py",
              },
            ],
          },
          error_code: null,
          error_message: null,
          started_at: "2026-12-26T21:01:10Z",
          ended_at: "2026-12-26T21:02:00Z",
        },
      ],
      messages: [
        {
          id: "msg_1",
          task_id: SAMPLE_TASK.id,
          attempt_id: "att_build_0",
          revision_number: 0,
          from_agent_id: "builder",
          to_agent_id: "security-auditor",
          message_type: "implementation_ready",
          summary: "Ready for independent security audit.",
          structured_content: {},
          created_at: "2026-12-26T21:01:02Z",
        },
      ],
      tool_executions: [
        {
          id: "te_1",
          task_id: SAMPLE_TASK.id,
          attempt_id: "att_build_0",
          agent_id: "builder",
          turn_number: 2,
          tool_name: "run_tests",
          arguments_redacted: { target: "tests/" },
          status: "succeeded",
          exit_code: 0,
          duration_ms: 412,
          output_preview: "4 passed in 0.14s",
          approval_id: null,
          created_at: "2026-12-26T21:00:40Z",
        },
      ],
      model_requests: [
        {
          id: "mr_1",
          attempt_id: "att_build_0",
          agent_id: "builder",
          turn_number: 1,
          provider: "ollama",
          model_name: "qwen2.5-coder:7b",
          status: "succeeded",
          latency_ms: 1850,
          prompt_tokens: 900,
          completion_tokens: 220,
          thinking_tokens: null,
          total_tokens: 1120,
          estimated_cost_usd: 0,
          is_cost_estimate: false,
          created_at: "2026-12-26T21:00:20Z",
        },
      ],
      approvals: [
        {
          id: "apr_1",
          task_id: SAMPLE_TASK.id,
          attempt_id: "att_rev_0",
          requesting_agent_id: "builder",
          action_type: "merge_worktree",
          risk_level: "medium",
          reason: "Apply verified worktree diff",
          proposed_changes: {},
          action_sha256: "abcdef1234567890abcdef1234567890",
          status: "pending",
          decision_note: null,
          decided_at: null,
          expires_at: "2026-12-27T21:00:00Z",
          created_at: "2026-12-26T21:03:00Z",
        },
      ],
      artifacts: [],
    };

    render(
      <div>
        <TaskPipelineStepper task={SAMPLE_TASK} />
        <ExecutionInspector detail={detail} />
      </div>
    );

    const pipeline = screen.getByLabelText(
      /Five-stage task execution pipeline/i
    );
    expect(within(pipeline).getByText("@builder")).toBeInTheDocument();
    expect(
      within(pipeline).getByText("@security-auditor")
    ).toBeInTheDocument();
    expect(screen.getByText(/Unbounded LIMIT parameter/i)).toBeInTheDocument();
    expect(screen.getByText(/Test Execution: run_tests/i)).toBeInTheDocument();
    expect(screen.getByText(/Approval Gate · merge_worktree/i)).toBeInTheDocument();

    // Filter down to Approval Gates only
    fireEvent.click(screen.getByRole("button", { name: /Approval Gates/i }));
    expect(screen.getByText(/Approval Gate · merge_worktree/i)).toBeInTheDocument();
    expect(
      screen.queryByText(/Test Execution: run_tests/i)
    ).not.toBeInTheDocument();
  });

  it("normalizes mixed Windows containment directory paths cleanly", () => {
    expect(normalizeWindowsPath("X:\\Multi agents\\./data/workspaces")).toBe(
      "X:\\Multi agents\\data\\workspaces"
    );
  });

  it("deduplicates and orders live WebSocket events strictly by monotonic seq", () => {
    const evt2: EventEnvelope = {
      seq: 2,
      event_id: "evt_0002",
      timestamp: "2026-12-26T04:00:02Z",
      event_type: "agent.activated",
      category: "agent",
      source: "control_plane",
      correlation_id: "cor_12345678",
      task_id: "tsk_1",
      attempt_id: "att_1",
      agent_id: "builder",
      severity: "info",
      summary: "Builder activated",
      payload: {},
    };
    const evt1: EventEnvelope = {
      ...evt2,
      seq: 1,
      event_id: "evt_0001",
      event_type: "task.created",
      category: "task",
      summary: "Task created",
    };

    let st = controlRoomReducer(initialControlRoomState, {
      type: "INGEST_LIVE_EVENT",
      event: evt2,
    });
    st = controlRoomReducer(st, { type: "INGEST_LIVE_EVENT", event: evt1 });
    st = controlRoomReducer(st, { type: "INGEST_LIVE_EVENT", event: evt2 });

    expect(st.events.map((e) => e.seq)).toEqual([1, 2]);
    expect(st.latestEventSeq).toBe(2);
  });
});
