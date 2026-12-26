import { useCallback, useEffect, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { StatusBadge, formatTimestamp } from "../../components/StatusBadge";
import { apiClient } from "../../services/apiClient";
import { useControlRoom } from "../../stores/controlRoomStore";
import type { EvaluationRunRecord, UsageAnalytics } from "../../types/api";

export function AnalyticsView() {
  const { state } = useControlRoom();
  const [data, setData] = useState<UsageAnalytics | null>(null);
  const [evalRuns, setEvalRuns] = useState<EvaluationRunRecord[]>([]);
  const [evalProvider, setEvalProvider] = useState<"ollama" | "gemini">(
    "ollama"
  );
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
      await apiClient.runEvaluations({ provider: evalProvider });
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

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-lg font-semibold tracking-tight">
          Operational Usage, Latency &amp; Workflow Analytics
        </h1>
        <p className="text-xs text-[#9BA4B4]">
          Derived strictly from persisted SQLite <code>model_requests</code> and{" "}
          <code>tasks</code> tables. Cloud costs are explicitly marked as estimates.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="rounded-md border border-[#232933] bg-[#111419] p-4">
          <div className="text-[11px] font-mono uppercase text-[#667085]">
            Total Model Requests
          </div>
          <div className="text-2xl font-mono font-semibold mt-1 tabular-nums">
            {totalRequests}
          </div>
        </div>
        <div className="rounded-md border border-[#232933] bg-[#111419] p-4">
          <div className="text-[11px] font-mono uppercase text-[#667085]">
            Total Tokens Processed
          </div>
          <div className="text-2xl font-mono font-semibold mt-1 tabular-nums text-[#38BDF8]">
            {totalTokens.toLocaleString()}
          </div>
        </div>
        <div className="rounded-md border border-[#232933] bg-[#111419] p-4">
          <div className="text-[11px] font-mono uppercase text-[#667085]">
            Estimated Cloud Spend (USD)
          </div>
          <div className="text-2xl font-mono font-semibold mt-1 tabular-nums text-[#34D399]">
            ${totalEstUsd.toFixed(4)}{" "}
            <span className="text-xs text-[#9BA4B4]">Est.</span>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Latency by Model Chart */}
        <div className="rounded-md border border-[#232933] bg-[#111419] p-4">
          <h2 className="text-xs font-mono uppercase tracking-wider text-[#9BA4B4] mb-3">
            Average Latency by Model (ms)
          </h2>
          {!data || data.by_model.length === 0 ? (
            <div className="h-56 flex items-center justify-center text-xs text-[#667085]">
              Execute a task to populate real model latency measurements.
            </div>
          ) : (
            <div className="h-56">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.by_model}>
                  <CartesianGrid stroke="#232933" strokeDasharray="3 3" />
                  <XAxis
                    dataKey="model_name"
                    stroke="#9BA4B4"
                    fontSize={11}
                  />
                  <YAxis stroke="#9BA4B4" fontSize={11} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "#111419",
                      borderColor: "#2E3644",
                      fontSize: 12,
                    }}
                  />
                  <Bar
                    dataKey="avg_latency_ms"
                    fill="#38BDF8"
                    radius={[3, 3, 0, 0]}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        {/* Task Outcomes & Revision Efficiency */}
        <div className="rounded-md border border-[#232933] bg-[#111419] p-4">
          <h2 className="text-xs font-mono uppercase tracking-wider text-[#9BA4B4] mb-3">
            Task Outcomes &amp; Average Revision Cycles
          </h2>
          {!data || data.task_outcomes.length === 0 ? (
            <div className="h-56 flex items-center justify-center text-xs text-[#667085]">
              No task outcomes recorded yet.
            </div>
          ) : (
            <div className="h-56">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.task_outcomes}>
                  <CartesianGrid stroke="#232933" strokeDasharray="3 3" />
                  <XAxis dataKey="status" stroke="#9BA4B4" fontSize={11} />
                  <YAxis stroke="#9BA4B4" fontSize={11} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "#111419",
                      borderColor: "#2E3644",
                      fontSize: 12,
                    }}
                  />
                  <Bar dataKey="count" fill="#10B981" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      {/* Safe Workflow Evaluation & Controlled Improvement Suite */}
      <div className="rounded-md border border-[#232933] bg-[#111419] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-xs font-mono uppercase tracking-wider text-[#9BA4B4]">
              Safe Workflow Evaluation Benchmark Suite
            </h2>
            <p className="text-xs text-[#667085] mt-0.5">
              Runs isolated regression &amp; security-defect detection benchmarks and generates read-only tuning recommendations (zero autonomous self-modification)
            </p>
          </div>

          <div className="flex items-center gap-2">
            <select
              value={evalProvider}
              onChange={(e) =>
                setEvalProvider(e.target.value as "ollama" | "gemini")
              }
              className="rounded border border-[#232933] bg-[#0B0D10] px-2.5 py-1.5 text-xs"
            >
              <option value="ollama">Local Ollama</option>
              <option value="gemini">Cloud Gemini</option>
            </select>
            <button
              type="button"
              disabled={runningEval}
              onClick={handleRunEvaluations}
              className="px-3.5 py-1.5 rounded bg-[#38BDF8] text-[#0B0D10] font-semibold text-xs hover:bg-[#7DD3FC] disabled:opacity-40 cursor-pointer"
            >
              {runningEval ? "Running Benchmarks..." : "Run Evaluation Suite"}
            </button>
          </div>
        </div>

        {evalError && (
          <div className="rounded border border-[#EF4444]/40 bg-[#EF4444]/10 p-2.5 text-xs text-[#FCA5A5]">
            {evalError}
          </div>
        )}

        {evalRuns.length === 0 ? (
          <div className="text-xs text-[#667085] py-2">
            No workflow benchmark runs executed yet. Click &ldquo;Run Evaluation Suite&rdquo; to evaluate active provider defect detection.
          </div>
        ) : (
          <div className="space-y-2.5">
            {evalRuns.slice(0, 5).map((run) => (
              <div
                key={run.event_id}
                className="rounded border border-[#232933] bg-[#171B22] p-3 text-xs space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <StatusBadge
                      status={
                        run.report.passed_cases === run.report.total_cases
                          ? "pass"
                          : "warn"
                      }
                    />
                    <span className="font-mono text-[#E6EAF0]">
                      {run.summary}
                    </span>
                  </div>
                  <span className="font-mono text-[11px] text-[#667085]">
                    {formatTimestamp(run.timestamp)}
                  </span>
                </div>

                {run.report.outcomes?.map((o) => (
                  <div
                    key={o.case_id}
                    className="rounded bg-[#0B0D10] border border-[#232933] px-2.5 py-1.5 font-mono text-[11px] flex flex-wrap items-center justify-between gap-2"
                  >
                    <span className="text-[#CBD5E1]">
                      {o.case_id}: {o.detail}
                    </span>
                    <span className="text-[#9BA4B4] tabular-nums">
                      {o.turns_used} turn(s) · {o.duration_ms}ms
                    </span>
                  </div>
                ))}

                {run.report.operator_recommendations?.length > 0 && (
                  <div className="text-[11px] text-[#9BA4B4]">
                    <strong className="text-[#E6EAF0]">
                      Operator Recommendations:
                    </strong>{" "}
                    {run.report.operator_recommendations.join(" ")}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
