import { motion } from "framer-motion";
import { AgentsView } from "./features/agents/AgentsView";
import { AnalyticsView } from "./features/analytics/AnalyticsView";
import { ApprovalsView } from "./features/approvals/ApprovalsView";
import { OverviewView } from "./features/dashboard/OverviewView";
import { MemoryView } from "./features/memory/MemoryView";
import { ModelsView } from "./features/models/ModelsView";
import { SettingsView } from "./features/settings/SettingsView";
import { TasksView } from "./features/tasks/TasksView";
import { AppShell } from "./layouts/AppShell";
import { ActivityPage } from "./pages/ActivityPage";
import {
  ControlRoomProvider,
  useControlRoom,
} from "./stores/controlRoomStore";

function ActiveSectionRouter() {
  const { state } = useControlRoom();

  const renderSection = () => {
    switch (state.activeSection) {
      case "overview":
        return <OverviewView />;
      case "agents":
        return <AgentsView />;
      case "tasks":
        return <TasksView />;
      case "activity":
        return <ActivityPage />;
      case "models":
        return <ModelsView />;
      case "memory":
        return <MemoryView />;
      case "analytics":
        return <AnalyticsView />;
      case "approvals":
        return <ApprovalsView />;
      case "settings":
        return <SettingsView />;
      default:
        return <OverviewView />;
    }
  };

  return (
    <motion.div
      key={state.activeSection}
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.14, ease: "easeOut" }}
      className="min-w-0"
    >
      {renderSection()}
    </motion.div>
  );
}

export function ControlRoomWorkspace() {
  return (
    <AppShell>
      <ActiveSectionRouter />
    </AppShell>
  );
}

export function App() {
  return (
    <ControlRoomProvider>
      <ControlRoomWorkspace />
    </ControlRoomProvider>
  );
}
