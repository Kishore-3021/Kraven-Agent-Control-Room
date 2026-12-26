import { useEffect, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { apiClient } from "../../services/apiClient";
import { useControlRoom } from "../../stores/controlRoomStore";
import type { UsageAnalytics } from "../../types/api";

export function AnalyticsView() {
  const { state } = useControlRoom();
  const [data, setData] = useState<UsageAnalytics | null>(null);

  useEffect(() => {
    let active = true;
    apiClient
      .getUsageAnalytics()
      .then((res) => {
        if (active) setData(res);
      })
      .catch(() => {
        if (active) setData(null);
      });
    return () => {
      active = false;
    };
  }, [state.latestEventSeq]);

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
    </div>
  );
}
