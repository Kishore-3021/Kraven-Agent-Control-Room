interface StatusBadgeProps {
  status: string;
  className?: string;
}

const STYLES: Record<string, string> = {
  healthy: "bg-[#10B981]/12 text-[#34D399] border-[#10B981]/30",
  live: "bg-[#10B981]/12 text-[#34D399] border-[#10B981]/30",
  completed: "bg-[#10B981]/12 text-[#34D399] border-[#10B981]/30",
  succeeded: "bg-[#10B981]/12 text-[#34D399] border-[#10B981]/30",
  approved: "bg-[#10B981]/12 text-[#34D399] border-[#10B981]/30",
  pass: "bg-[#10B981]/12 text-[#34D399] border-[#10B981]/30",

  executing: "bg-[#8B5CF6]/16 text-[#C4B5FD] border-[#8B5CF6]/40",
  running: "bg-[#8B5CF6]/16 text-[#C4B5FD] border-[#8B5CF6]/40",
  building: "bg-[#8B5CF6]/16 text-[#C4B5FD] border-[#8B5CF6]/40",
  preparing_workspace: "bg-[#8B5CF6]/16 text-[#C4B5FD] border-[#8B5CF6]/40",
  dispatched: "bg-[#8B5CF6]/16 text-[#C4B5FD] border-[#8B5CF6]/40",
  reviewing: "bg-[#A78BFA]/15 text-[#DDD6FE] border-[#A78BFA]/40",
  restricted_local: "bg-[#8B5CF6]/14 text-[#C4B5FD] border-[#8B5CF6]/35",

  awaiting_approval: "bg-[#F59E0B]/14 text-[#FBBF24] border-[#F59E0B]/35",
  waiting_approval: "bg-[#F59E0B]/14 text-[#FBBF24] border-[#F59E0B]/35",
  pending: "bg-[#F59E0B]/14 text-[#FBBF24] border-[#F59E0B]/35",
  revision_requested: "bg-[#F59E0B]/14 text-[#FBBF24] border-[#F59E0B]/35",
  changes_requested: "bg-[#F59E0B]/14 text-[#FBBF24] border-[#F59E0B]/35",
  degraded: "bg-[#F59E0B]/14 text-[#FBBF24] border-[#F59E0B]/35",
  reconnecting: "bg-[#F59E0B]/14 text-[#FBBF24] border-[#F59E0B]/35",
  major: "bg-[#F59E0B]/14 text-[#FBBF24] border-[#F59E0B]/35",
  high: "bg-[#F59E0B]/14 text-[#FBBF24] border-[#F59E0B]/35",
  warn: "bg-[#F59E0B]/14 text-[#FBBF24] border-[#F59E0B]/35",

  failed: "bg-[#EF4444]/14 text-[#F87171] border-[#EF4444]/35",
  error: "bg-[#EF4444]/14 text-[#F87171] border-[#EF4444]/35",
  unhealthy: "bg-[#EF4444]/14 text-[#F87171] border-[#EF4444]/35",
  offline: "bg-[#EF4444]/14 text-[#F87171] border-[#EF4444]/35",
  rejected: "bg-[#EF4444]/14 text-[#F87171] border-[#EF4444]/35",
  blocked: "bg-[#EF4444]/14 text-[#F87171] border-[#EF4444]/35",
  critical: "bg-[#EF4444]/14 text-[#F87171] border-[#EF4444]/35",
  timed_out: "bg-[#EF4444]/14 text-[#F87171] border-[#EF4444]/35",
};

const DEFAULT_STYLE = "bg-[#1B1E27] text-[#9CA3AF] border-[#2F3342]";

export function StatusBadge({ status, className = "" }: StatusBadgeProps) {
  const key = (status || "unknown").toLowerCase();
  const color = STYLES[key] || DEFAULT_STYLE;
  const isAnimated =
    key === "executing" ||
    key === "building" ||
    key === "reviewing" ||
    key === "running" ||
    key === "preparing_workspace";

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded px-2 py-0.5 text-[10px] font-mono font-medium uppercase tracking-wider border whitespace-nowrap shrink-0 ${color} ${className}`}
    >
      {isAnimated && (
        <span className="h-1.5 w-1.5 rounded-full bg-current animate-pulse" />
      )}
      {status.replace(/_/g, " ")}
    </span>
  );
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val.toFixed(idx >= 2 ? 1 : 0)} ${units[idx]}`;
}

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const diffSec = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return date.toLocaleDateString();
}

export function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString([], {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}
