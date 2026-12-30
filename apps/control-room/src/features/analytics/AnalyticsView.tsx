import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { StatusBadge, formatTimestamp } from "../../components/StatusBadge";
import { AnalyticsIcon } from "../../components/ui/Icons";
import {
  Button,
  EmptyState,
  MetricCard,
  PageHeader,
  Select,
  Surface,
  SurfaceHeader,
} from "../../components/ui/Primitives";
import { apiClient } from "../../services/apiClient";
import { useControlRoom } from "../../stores/controlRoomStore";
import type { EvaluationRunRecord, UsageAnalytics } from "../../types/api";

function outcomeBarColor(status: string): string {
  const key = status.toLowerCase();
  if (key === "completed" || key === "succeeded") return "#10B981";
  if (key === "failed" || key === "error") return "#EF4444";
  if (key === "awaiting_approval" || key === "paused") return "#F59E0B";
  return "#8B5CF6";
}

const CHART_TOOLTIP_STYLE = {
  backgroundColor: "#14161D",
  borderColor: "#2F3342",
  borderRadius: "8px",
  fontSize: "12px",
  color: "#F3F4F6",
};

export function AnalyticsView() {
  const { state } = useControlRoom();
  const [data, setData] = useState<UsageAnalytics | null>(null);
  const [evalRuns, setEvalRuns] = useState<EvaluationRunRecord[]>([]);
  const [evalProvider, setEvalProvider] = useState<"ollama" | "gemini">(
    "ollama"
  );
  const [evalSuiteId, setEvalSuiteId] = useState<
    "core_regression" | "workforce_multi_domain"
  >("core_regression");
  const [runningEval, setRunningEval] = useState(false);
  const [evalError, setEvalError] = useState<string | null>(null);

  const loadAnalytics = useCallback(() => {
    Promise.all([apiClient.getUsageAnalytics(), apiClient.listEvaluations()])
      .then(([usageRes, evalRes]) => {
        setData(usageRes);
        setEvalRuns(evalRes.evaluations);
      })
      .catch(() => null);
  }, []);

  useEffect(() => {
    loadAnalytics();
  }, [loadAnalytics, state.latestEventSeq]);

  const handleRunEvaluations = async () => {
    setRunningEval(true);
    setEvalError(null);
    try {
      await apiClient.runEvaluations({
        provider: evalProvider,
        suite_id: evalSuiteId,
      });
      loadAnalytics();
    } catch (err) {
      setEvalError(
        err instanceof Error ? err.message : "Workflow evaluation failed"
      );
    } finally {
      setRunningEval(false);
    }
  };

  const totalTokens =
    data?.by_model.reduce((acc, m) => acc + m.total_tokens, 0) ?? 0;
  const totalRequests =
    data?.by_model.reduce((acc, m) => acc + m.total_requests, 0) ?? 0;
  const totalEstUsd =
    data?.by_model.reduce((acc, m) => acc + (m.estimated_cost_usd || 0), 0) ??
    0;
  const avgLatencyAll =
    data && data.by_model.length > 0 && totalRequests > 0
      ? Math.round(
          data.by_model.reduce(
            (acc, m) => acc + m.avg_latency_ms * m.total_requests,
            0
          ) / totalRequests
        )
      : 0;

  const chronologicalRequests = useMemo(() => {
    if (!data?.recent_requests) return [];
    return [...data.recent_requests]
      .reverse()
      .slice(-24)
      .map((r, idx) => ({
        idx: `#${idx + 1}`,
        time: formatTimestamp(r.created_at),
        model: r.model_name,
        latency_ms: r.latency_ms,
        total_tokens: r.total_tokens,
      }));
  }, [data]);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="07 · Telemetry & Benchmarks"
        title="Operational Usage, Latency & Workflow Analytics"
        subtitle="Derived strictly from persisted SQLite model_requests and tasks tables. Cloud API costs are labeled as estimates; local Ollama inference incurs zero API spend."
      />

      {/* Top Analytics KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <MetricCard
          label="Total Model Requests"
          value={totalRequests}
          subtext={`${data?.by_model.length ?? 0} distinct models observed`}
          accent="default"
        />
        <MetricCard
          label="Tokens Processed"
          value={totalTokens.toLocaleString()}
          subtext="Prompt + completion tokens"
          accent="violet"
        />
        <MetricCard
          label="Weighted Avg Latency"
          value={`${avgLatencyAll.toLocaleString()} ms`}
          subtext="Across all recorded LLM turns"
          accent="default"
        />
        <MetricCard
          label="Est. Cloud Spend"
          value={`$${totalEstUsd.toFixed(4)}`}
          subtext="Local Ollama = $0.0000"
          accent="emerald"
        />
      </div>

      {/* Primary Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Surface className="overflow-hidden">
          <SurfaceHeader
            title="Average Latency by Model (ms)"
            subtitle="Mean round-trip inference duration per model"
          />
          {!data || data.by_model.length === 0 ? (
            <EmptyState
              icon={<AnalyticsIcon className="w-5 h-5" />}
              title="No Model Latency Data Yet"
              description="Execute a task to record real provider round-trip latency measurements."
            />
          ) : (
            <div className="p-4">
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={data.by_model}
                    margin={{ top: 8, right: 12, left: 0, bottom: 4 }}
                  >
                    <CartesianGrid
                      stroke="#222530"
                      strokeDasharray="3 3"
                      vertical={false}
                    />
                    <XAxis
                      dataKey="model_name"
                      stroke="#9CA3AF"
                      fontSize={11}
                      tickLine={false}
                    />
                    <YAxis
                      stroke="#9CA3AF"
                      fontSize={11}
                      tickLine={false}
                      allowDecimals={false}
                    />
                    <Tooltip
                      cursor={{ fill: "rgba(139, 92, 246, 0.08)" }}
                      contentStyle={CHART_TOOLTIP_STYLE}
                    />
                    <Bar
                      dataKey="avg_latency_ms"
                      name="Avg Latency (ms)"
                      fill="#8B5CF6"
                      maxBarSize={44}
                      radius={[4, 4, 0, 0]}
                      isAnimationActive={false}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}
        </Surface>

        <Surface className="overflow-hidden flex flex-col justify-between">
          <SurfaceHeader
            title="Task Outcomes & Revision Efficiency"
            subtitle="Persisted task terminal distributions and mean revision cycles"
          />
          {!data || data.task_outcomes.length === 0 ? (
            <EmptyState
              icon={<AnalyticsIcon className="w-5 h-5" />}
              title="No Task Outcomes Recorded"
              description="Task completion and revision statistics appear once tasks reach terminal states."
            />
          ) : (
            <div className="p-4 space-y-3">
              <div className="h-48">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={data.task_outcomes}
                    margin={{ top: 8, right: 12, left: 0, bottom: 4 }}
                  >
                    <CartesianGrid
                      stroke="#222530"
                      strokeDasharray="3 3"
                      vertical={false}
                    />
                    <XAxis
                      dataKey="status"
                      stroke="#9CA3AF"
                      fontSize={11}
                      tickLine={false}
                    />
                    <YAxis
                      stroke="#9CA3AF"
                      fontSize={11}
                      tickLine={false}
                      allowDecimals={false}
                    />
                    <Tooltip
                      cursor={{ fill: "rgba(139, 92, 246, 0.08)" }}
                      contentStyle={CHART_TOOLTIP_STYLE}
                    />
                    <Bar
                      dataKey="count"
                      name="Tasks"
                      maxBarSize={44}
                      radius={[4, 4, 0, 0]}
                      isAnimationActive={false}
                    >
                      {data.task_outcomes.map((entry) => (
                        <Cell
                          key={entry.status}
                          fill={outcomeBarColor(entry.status)}
                        />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>

              {/* Explicit Revision Cycle Breakdown */}
              <div className="flex flex-wrap gap-2 pt-2 border-t border-[#222530]">
                {data.task_outcomes.map((o) => (
                  <div
                    key={o.status}
                    className="px-2.5 py-1 rounded-md bg-[#14161D] border border-[#222530] text-[11px] font-mono flex items-center gap-2 tabular-nums"
                  >
                    <StatusBadge status={o.status} />
                    <span className="text-[#F3F4F6]">{o.count} task(s)</span>
                    <span className="text-[#6B7280]">·</span>
                    <span className="text-[#9CA3AF]">
                      avg {Number(o.avg_revisions || 0).toFixed(1)} rev
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </Surface>
      </div>

      {/* Recent Request Latency Timeline */}
      {chronologicalRequests.length > 1 && (
        <Surface className="overflow-hidden">
          <SurfaceHeader
            title={`Recent Inference Latency Series (Last ${chronologicalRequests.length} Calls)`}
            subtitle="Chronological per-turn latency trace across active models"
          />
          <div className="p-4 h-52">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart
                data={chronologicalRequests}
                margin={{ top: 8, right: 12, left: 0, bottom: 0 }}
              >
                <defs>
                  <linearGradient id="krVioletFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#8B5CF6" stopOpacity={0.32} />
                    <stop offset="95%" stopColor="#8B5CF6" stopOpacity={0.0} />
                  </linearGradient>
                </defs>
                <CartesianGrid
                  stroke="#222530"
                  strokeDasharray="3 3"
                  vertical={false}
                />
                <XAxis
                  dataKey="time"
                  stroke="#9CA3AF"
                  fontSize={10}
                  tickLine={false}
                />
                <YAxis
                  stroke="#9CA3AF"
                  fontSize={11}
                  tickLine={false}
                  allowDecimals={false}
                />
                <Tooltip contentStyle={CHART_TOOLTIP_STYLE} />
                <Area
                  type="monotone"
                  dataKey="latency_ms"
                  name="Latency (ms)"
                  stroke="#A78BFA"
                  strokeWidth={1.8}
                  fill="url(#krVioletFill)"
                  isAnimationActive={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </Surface>
      )}

      {/* Safe Workflow Evaluation Benchmark Suite */}
      <Surface className="p-4 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-xs font-mono uppercase tracking-wider text-[#D1D5DB]">
              Safe Workflow Evaluation Benchmark Suite
            </h2>
            <p className="text-xs text-[#6B7280] mt-0.5">
              Executes isolated regression &amp; security-defect detection
              benchmarks and emits read-only tuning recommendations (zero
              autonomous self-modification).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="w-56">
              <Select
                aria-label="Evaluation benchmark suite"
                value={evalSuiteId}
                onChange={(e) =>
                  setEvalSuiteId(
                    e.target.value as
                      | "core_regression"
                      | "workforce_multi_domain"
                  )
                }
              >
                <option value="core_regression">
                  Core SQLi Regression (1 Case)
                </option>
                <option value="workforce_multi_domain">
                  Multi-Domain Workforce (4 Engines)
                </option>
              </Select>
            </div>
            <div className="w-36">
              <Select
                aria-label="Evaluation provider"
                value={evalProvider}
                onChange={(e) =>
                  setEvalProvider(e.target.value as "ollama" | "gemini")
                }
              >
                <option value="ollama">Local Ollama</option>
                <option value="gemini">Cloud Gemini</option>
              </Select>
            </div>
            <Button
              variant="primary"
              size="sm"
              disabled={runningEval}
              onClick={() => void handleRunEvaluations()}
            >
              {runningEval ? "Running Benchmarks..." : "Run Evaluation Suite"}
            </Button>
          </div>
        </div>

        {evalError && (
          <div className="rounded-md border border-[#EF4444]/40 bg-[#EF4444]/10 p-2.5 text-xs text-[#FCA5A5]">
            {evalError}
          </div>
        )}

        {evalRuns.length === 0 ? (
          <div className="rounded-md border border-[#222530] bg-[#14161D] p-4 text-xs text-[#9CA3AF]">
            No workflow benchmark runs recorded yet. Trigger{" "}
            <strong>Run Evaluation Suite</strong> to benchmark active provider
            defect detection.
          </div>
        ) : (
          <div className="space-y-2.5">
            {evalRuns.slice(0, 5).map((run) => (
              <div
                key={run.event_id}
                className="rounded-lg border border-[#222530] bg-[#14161D] p-3.5 text-xs space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge
                      status={
                        run.report.passed_cases === run.report.total_cases
                          ? "pass"
                          : "warn"
                      }
                    />
                    <span className="font-mono text-[#F3F4F6]">
                      {run.summary}
                    </span>
                  </div>
                  <span className="font-mono text-[11px] text-[#6B7280] tabular-nums">
                    {formatTimestamp(run.timestamp)}
                  </span>
                </div>

                {run.report.outcomes?.map((o) => (
                  <div
                    key={o.case_id}
                    className="rounded-md bg-[#0B0C0F] border border-[#222530] px-3 py-2 font-mono text-[11px] flex flex-wrap items-center justify-between gap-2"
                  >
                    <span className="text-[#D1D5DB]">
                      <strong className="text-[#C4B5FD]">{o.case_id}</strong>
                      {o.agent_id ? ` (@${o.agent_id})` : ""}: {o.detail}
                    </span>
                    <span className="text-[#9CA3AF] tabular-nums shrink-0">
                      {o.grader_used ? `${o.grader_used} · ` : ""}
                      {o.turns_used} turn(s) · {o.duration_ms}ms
                    </span>
                  </div>
                ))}

                {run.report.operator_recommendations?.length > 0 && (
                  <div className="text-[11px] text-[#9CA3AF]">
                    <strong className="text-[#F3F4F6]">
                      Operator Recommendations:
                    </strong>{" "}
                    {run.report.operator_recommendations.join(" ")}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </Surface>
    </div>
  );
}
