import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useReducer,
  type ReactNode,
} from "react";
import { useEventStream, type StreamConnectionState } from "../hooks/useEventStream";
import { apiClient } from "../services/apiClient";
import type {
  AgentSummary,
  ApprovalRecord,
  EventEnvelope,
  NavigationSection,
  OverviewSnapshot,
  TaskSummary,
} from "../types/api";

export interface ControlRoomState {
  activeSection: NavigationSection;
  selectedAgentId: string;
  selectedTaskId: string | null;
  isCreateTaskOpen: boolean;
  loadingInitial: boolean;
  backendError: string | null;
  latestEventSeq: number;
  overview: OverviewSnapshot | null;
  agents: AgentSummary[];
  tasks: TaskSummary[];
  events: EventEnvelope[];
  approvals: ApprovalRecord[];
  defaultWorkspacePath: string;
}

export type Action =
  | { type: "NAVIGATE"; section: NavigationSection; agentId?: string; taskId?: string | null }
  | { type: "SET_CREATE_TASK_OPEN"; open: boolean }
  | {
      type: "HYDRATE_SNAPSHOT";
      overview: OverviewSnapshot;
      tasks: TaskSummary[];
      events: EventEnvelope[];
      approvals: ApprovalRecord[];
      defaultWorkspacePath?: string;
    }
  | { type: "SET_BACKEND_ERROR"; error: string }
  | { type: "INGEST_LIVE_EVENT"; event: EventEnvelope }
  | { type: "UPSERT_TASK"; task: TaskSummary }
  | { type: "UPSERT_APPROVAL"; approval: ApprovalRecord };

export const initialControlRoomState: ControlRoomState = {
  activeSection: "overview",
  selectedAgentId: "builder",
  selectedTaskId: null,
  isCreateTaskOpen: false,
  loadingInitial: true,
  backendError: null,
  latestEventSeq: 0,
  overview: null,
  agents: [],
  tasks: [],
  events: [],
  approvals: [],
  defaultWorkspacePath: "",
};

export function controlRoomReducer(
  state: ControlRoomState,
  action: Action
): ControlRoomState {
  switch (action.type) {
    case "NAVIGATE":
      return {
        ...state,
        activeSection: action.section,
        selectedAgentId: action.agentId ?? state.selectedAgentId,
        selectedTaskId:
          action.taskId !== undefined ? action.taskId : state.selectedTaskId,
      };

    case "SET_CREATE_TASK_OPEN":
      return { ...state, isCreateTaskOpen: action.open };

    case "SET_BACKEND_ERROR":
      return { ...state, loadingInitial: false, backendError: action.error };

    case "HYDRATE_SNAPSHOT": {
      const mergedEvents = deduplicateAndSortEvents([
        ...action.overview.recent_events,
        ...action.events,
      ]);
      const maxSeq = Math.max(
        action.overview.latest_event_seq,
        mergedEvents.length > 0 ? mergedEvents[mergedEvents.length - 1].seq : 0
      );
      return {
        ...state,
        loadingInitial: false,
        backendError: null,
        latestEventSeq: maxSeq,
        overview: action.overview,
        agents: action.overview.agents,
        tasks: action.tasks,
        events: mergedEvents,
        approvals: action.approvals,
        defaultWorkspacePath:
          action.defaultWorkspacePath ?? state.defaultWorkspacePath,
        selectedTaskId:
          state.selectedTaskId ??
          (action.tasks.length > 0 ? action.tasks[0].id : null),
      };
    }

    case "INGEST_LIVE_EVENT": {
      if (state.events.some((e) => e.seq === action.event.seq)) {
        return state;
      }
      const nextEvents = deduplicateAndSortEvents([
        ...state.events,
        action.event,
      ]).slice(-400);
      return {
        ...state,
        latestEventSeq: Math.max(state.latestEventSeq, action.event.seq),
        events: nextEvents,
      };
    }

    case "UPSERT_TASK": {
      const exists = state.tasks.some((t) => t.id === action.task.id);
      const nextTasks = exists
        ? state.tasks.map((t) => (t.id === action.task.id ? action.task : t))
        : [action.task, ...state.tasks];
      return {
        ...state,
        tasks: nextTasks,
        selectedTaskId: state.selectedTaskId ?? action.task.id,
      };
    }

    case "UPSERT_APPROVAL": {
      const exists = state.approvals.some((a) => a.id === action.approval.id);
      const nextApprovals = exists
        ? state.approvals.map((a) =>
            a.id === action.approval.id ? action.approval : a
          )
        : [action.approval, ...state.approvals];
      return { ...state, approvals: nextApprovals };
    }

    default:
      return state;
  }
}

function deduplicateAndSortEvents(events: EventEnvelope[]): EventEnvelope[] {
  const map = new Map<number, EventEnvelope>();
  for (const e of events) {
    map.set(e.seq, e);
  }
  return Array.from(map.values()).sort((a, b) => a.seq - b.seq);
}

interface ControlRoomContextValue {
  state: ControlRoomState;
  connectionState: StreamConnectionState;
  dispatch: React.Dispatch<Action>;
  refreshAll: () => Promise<void>;
}

const ControlRoomContext = createContext<ControlRoomContextValue | null>(null);

export function ControlRoomProvider({
  children,
  disableAutoConnect = false,
}: {
  children: ReactNode;
  disableAutoConnect?: boolean;
}) {
  const [state, dispatch] = useReducer(
    controlRoomReducer,
    initialControlRoomState
  );

  const refreshAll = useCallback(async () => {
    try {
      const [overview, tasksRes, eventsRes, approvalsRes, settingsRes] =
        await Promise.all([
          apiClient.getOverview(),
          apiClient.listTasks(),
          apiClient.listEvents({ limit: 150 }),
          apiClient.listApprovals(),
          apiClient.getSettings().catch(() => null),
        ]);

      dispatch({
        type: "HYDRATE_SNAPSHOT",
        overview,
        tasks: tasksRes.tasks,
        events: eventsRes.events,
        approvals: approvalsRes.approvals,
        defaultWorkspacePath: settingsRes?.workspace_defaults?.repo_root,
      });
    } catch (err) {
      dispatch({
        type: "SET_BACKEND_ERROR",
        error:
          err instanceof Error
            ? err.message
            : "Unable to reach Rust Control Plane at 127.0.0.1:8080",
      });
    }
  }, []);

  useEffect(() => {
    if (disableAutoConnect) return;
    void refreshAll();
    const pollTimer = setInterval(() => {
      void refreshAll();
    }, 10000);
    return () => clearInterval(pollTimer);
  }, [disableAutoConnect, refreshAll]);

  const handleLiveEvent = useCallback(
    (evt: EventEnvelope) => {
      dispatch({ type: "INGEST_LIVE_EVENT", event: evt });
      // Trigger authoritative snapshot refresh whenever task, agent, or approval state mutates
      if (
        evt.category === "task" ||
        evt.category === "agent" ||
        evt.category === "approval" ||
        evt.category === "artifact"
      ) {
        void refreshAll();
      }
    },
    [refreshAll]
  );

  const { connectionState } = useEventStream({
    enabled: !disableAutoConnect && !state.loadingInitial,
    initialSeq: state.latestEventSeq,
    onEvent: handleLiveEvent,
    onResyncRequired: () => {
      void refreshAll();
    },
  });

  return (
    <ControlRoomContext.Provider
      value={{ state, connectionState, dispatch, refreshAll }}
    >
      {children}
    </ControlRoomContext.Provider>
  );
}

export function useControlRoom() {
  const ctx = useContext(ControlRoomContext);
  if (!ctx) {
    throw new Error("useControlRoom must be used within ControlRoomProvider");
  }
  return ctx;
}
