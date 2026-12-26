import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ControlRoomWorkspace } from "../src/App";
import {
  ControlRoomProvider,
  controlRoomReducer,
  initialControlRoomState,
} from "../src/stores/controlRoomStore";
import type { EventEnvelope } from "../src/types/api";

describe("Control Room Operations Console", () => {
  it("renders all 9 main navigation sections and switches views cleanly", () => {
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
      expect(within(nav).getByRole("button", { name: new RegExp(label, "i") })).toBeInTheDocument();
    }

    fireEvent.click(within(nav).getByRole("button", { name: /02 Agents/i }));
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

    fireEvent.click(screen.getByRole("button", { name: /08 Approvals/i }));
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
    // Privacy select & provider override select
    fireEvent.change(selects[0], { target: { value: "restricted_local" } });
    fireEvent.change(selects[2], { target: { value: "gemini" } });

    expect(screen.getByText(/Privacy Gate Alert/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Submit Task/i })).toBeDisabled();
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
    st = controlRoomReducer(st, { type: "INGEST_LIVE_EVENT", event: evt2 }); // duplicate seq

    expect(st.events.map((e) => e.seq)).toEqual([1, 2]);
    expect(st.latestEventSeq).toBe(2);
  });
});
