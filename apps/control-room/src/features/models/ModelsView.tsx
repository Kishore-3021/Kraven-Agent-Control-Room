import { useCallback, useEffect, useState } from "react";
import { StatusBadge, formatBytes } from "../../components/StatusBadge";
import { apiClient } from "../../services/apiClient";
import type {
  ModelUsageSummary,
  ProviderConfigRecord,
  RoutingPolicy,
  SystemHealth,
} from "../../types/api";

export function ModelsView() {
  const [providersHealth, setProvidersHealth] = useState<
    SystemHealth["providers"] | null
  >(null);
  const [configs, setConfigs] = useState<ProviderConfigRecord[]>([]);
  const [usage, setUsage] = useState<ModelUsageSummary[]>([]);
  const [policy, setPolicy] = useState<RoutingPolicy | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    const [statusRes, policyRes] = await Promise.all([
      apiClient.getModelsStatus(),
      apiClient.getRoutingPolicy(),
    ]);
    setProvidersHealth(statusRes.providers_health);
    setConfigs(statusRes.provider_configs);
    setUsage(statusRes.usage_by_model);
    setPolicy(policyRes);
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleProbe = async (provider: "gemini" | "ollama") => {
    setSaving(true);
    try {
      const res = await apiClient.probeProviderHealth(provider);
      setProvidersHealth(res.providers_health);
      setConfigs(res.provider_configs);
      setNotice(`Refreshed ${provider} connection probe.`);
    } finally {
      setSaving(false);
    }
  };

  const handleSaveProviderDefaults = async (
    cfg: ProviderConfigRecord,
    builderModel: string,
    reviewerModel: string
  ) => {
    setSaving(true);
    try {
      await apiClient.updateProviderConfig(cfg.provider, {
        default_builder_model: builderModel,
        default_reviewer_model: reviewerModel,
        enabled: cfg.enabled,
      });
      await loadData();
      setNotice(`Saved default models for ${cfg.provider}.`);
    } finally {
      setSaving(false);
    }
  };

  const handleSavePolicy = async (updated: RoutingPolicy) => {
    setSaving(true);
    try {
      const saved = await apiClient.updateRoutingPolicy(updated);
      setPolicy(saved);
      setNotice("Updated privacy-aware model routing policy.");
    } finally {
      setSaving(false);
    }
  };

  const ollamaHealth = providersHealth?.ollama;
  const geminiHealth = providersHealth?.gemini;

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold tracking-tight">
            Model Providers &amp; Routing Policy
          </h1>
          <p className="text-xs text-[#9BA4B4]">
            Configure Gemini Cloud API and Local Ollama models, privacy gates, and 8 GB VRAM scheduling (credentials stay strictly server-side)
          </p>
        </div>
        {notice && (
          <span className="text-xs font-mono text-[#34D399] bg-[#10B981]/10 border border-[#10B981]/30 px-3 py-1 rounded">
            {notice}
          </span>
        )}
      </div>

      {/* Provider Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {configs.map((cfg) => {
          const isOllama = cfg.provider === "ollama";
          const status = isOllama
            ? ollamaHealth?.status || cfg.last_health_status
            : geminiHealth?.configured
              ? geminiHealth.status
              : "unconfigured";

          return (
            <ProviderCard
              key={cfg.provider}
              cfg={cfg}
              status={status}
              geminiConfigured={geminiHealth?.configured ?? false}
              availableModels={
                isOllama ? ollamaHealth?.available_models || [] : []
              }
              loadedModels={isOllama ? ollamaHealth?.loaded_models || [] : []}
              saving={saving}
              onProbe={() => handleProbe(cfg.provider)}
              onSaveDefaults={(b, r) => handleSaveProviderDefaults(cfg, b, r)}
            />
          );
        })}
      </div>

      {/* Routing Policy Editor */}
      {policy && (
        <div className="rounded-md border border-[#232933] bg-[#111419] p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-xs font-mono uppercase tracking-wider text-[#9BA4B4]">
                Privacy-Aware Routing Policy
              </h2>
              <p className="text-xs text-[#667085] mt-0.5">
                Invariant: <code>restricted_local</code> tasks are permanently barred from cloud fallback.
              </p>
            </div>
            <StatusBadge status="restricted_local" />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            <div className="rounded border border-[#232933] bg-[#171B22] p-3">
              <label className="block text-[#9BA4B4] mb-1">
                Global Routing Mode
              </label>
              <select
                value={policy.default_mode}
                onChange={(e) =>
                  handleSavePolicy({
                    ...policy,
                    default_mode: e.target
                      .value as RoutingPolicy["default_mode"],
                  })
                }
                className="w-full rounded border border-[#232933] bg-[#0B0D10] px-2.5 py-1.5 text-xs text-[#E6EAF0]"
              >
                <option value="hybrid_auto">
                  Hybrid Auto (Local coding + Cloud complex/review)
                </option>
                <option value="cloud_preferred">Cloud Preferred</option>
                <option value="local_only">Local Ollama Only</option>
              </select>
            </div>

            <label className="rounded border border-[#232933] bg-[#171B22] p-3 flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={policy.prefer_cross_provider_review}
                onChange={(e) =>
                  handleSavePolicy({
                    ...policy,
                    prefer_cross_provider_review: e.target.checked,
                  })
                }
                className="mt-0.5"
              />
              <div>
                <div className="font-medium text-[#E6EAF0]">
                  Cross-Provider Independent Review
                </div>
                <div className="text-[11px] text-[#9BA4B4]">
                  Route REVIEWER to Gemini when BUILDER uses local Ollama (non-restricted tasks)
                </div>
              </div>
            </label>

            <label className="rounded border border-[#232933] bg-[#171B22] p-3 flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={policy.allow_cloud_to_local_fallback}
                onChange={(e) =>
                  handleSavePolicy({
                    ...policy,
                    allow_cloud_to_local_fallback: e.target.checked,
                  })
                }
                className="mt-0.5"
              />
              <div>
                <div className="font-medium text-[#E6EAF0]">
                  Cloud &rarr; Local Fallback
                </div>
                <div className="text-[11px] text-[#9BA4B4]">
                  Fall back to local Ollama if Gemini quota/network fails
                </div>
              </div>
            </label>
          </div>
        </div>
      )}

      {/* Per-Model Request & Latency Summary */}
      <div className="rounded-md border border-[#232933] bg-[#111419] overflow-hidden">
        <div className="px-4 py-2.5 border-b border-[#232933] text-xs font-mono uppercase tracking-wider text-[#9BA4B4]">
          Recorded Model Usage &amp; Latency
        </div>
        {usage.length === 0 ? (
          <div className="p-5 text-xs text-[#667085]">
            No model invocations recorded yet. Usage metrics populate strictly from real agent executions.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs font-mono">
              <thead className="bg-[#141820] text-[#667085] text-[11px]">
                <tr>
                  <th className="px-3 py-2">Provider</th>
                  <th className="px-3 py-2">Model</th>
                  <th className="px-3 py-2">Requests (OK/Fail)</th>
                  <th className="px-3 py-2">Avg Latency</th>
                  <th className="px-3 py-2">Total Tokens</th>
                  <th className="px-3 py-2">Cost (USD)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#232933]/70 tabular-nums">
                {usage.map((u) => (
                  <tr key={`${u.provider}:${u.model_name}`}>
                    <td className="px-3 py-2 text-[#9BA4B4]">{u.provider}</td>
                    <td className="px-3 py-2 text-[#E6EAF0]">{u.model_name}</td>
                    <td className="px-3 py-2">
                      {u.total_requests} ({u.succeeded_requests}/
                      {u.failed_requests})
                    </td>
                    <td className="px-3 py-2">{u.avg_latency_ms} ms</td>
                    <td className="px-3 py-2">
                      {u.total_tokens.toLocaleString()}
                    </td>
                    <td className="px-3 py-2">
                      {u.estimated_cost_usd === null
                        ? "N/A"
                        : u.is_estimate
                          ? `$${u.estimated_cost_usd.toFixed(4)} (Est.)`
                          : "$0.0000 (Local)"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function ProviderCard({
  cfg,
  status,
  geminiConfigured,
  availableModels,
  loadedModels,
  saving,
  onProbe,
  onSaveDefaults,
}: {
  cfg: ProviderConfigRecord;
  status: string;
  geminiConfigured: boolean;
  availableModels: NonNullable<
    SystemHealth["providers"]["ollama"]["available_models"]
  >;
  loadedModels: NonNullable<
    SystemHealth["providers"]["ollama"]["loaded_models"]
  >;
  saving: boolean;
  onProbe: () => void;
  onSaveDefaults: (builderModel: string, reviewerModel: string) => void;
}) {
  const [builderModel, setBuilderModel] = useState(cfg.default_builder_model);
  const [reviewerModel, setReviewerModel] = useState(cfg.default_reviewer_model);

  return (
    <div className="rounded-md border border-[#232933] bg-[#111419] p-4 space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold uppercase tracking-wide">
            {cfg.provider === "ollama"
              ? "Local Ollama Daemon"
              : "Google Gemini Cloud API"}
          </h3>
          <div className="text-[11px] font-mono text-[#667085]">
            {cfg.provider === "ollama"
              ? cfg.base_url
              : geminiConfigured
                ? "Server-side GEMINI_API_KEY configured (redacted)"
                : "Server-side GEMINI_API_KEY not set in .env"}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <StatusBadge status={status} />
          <button
            type="button"
            disabled={saving}
            onClick={onProbe}
            className="px-2 py-1 rounded border border-[#2E3644] text-[11px] font-mono text-[#9BA4B4] hover:text-[#E6EAF0] cursor-pointer"
          >
            Probe
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
        <div>
          <label className="block text-[11px] text-[#9BA4B4] mb-1">
            Default BUILDER Model
          </label>
          {cfg.provider === "ollama" && availableModels.length > 0 ? (
            <select
              value={builderModel}
              onChange={(e) => setBuilderModel(e.target.value)}
              className="w-full rounded border border-[#232933] bg-[#0B0D10] px-2.5 py-1.5 font-mono text-xs"
            >
              {availableModels.map((m) => (
                <option key={m.name} value={m.name}>
                  {m.name} ({formatBytes(m.size_bytes)})
                </option>
              ))}
            </select>
          ) : (
            <input
              type="text"
              value={builderModel}
              onChange={(e) => setBuilderModel(e.target.value)}
              className="w-full rounded border border-[#232933] bg-[#0B0D10] px-2.5 py-1.5 font-mono text-xs"
            />
          )}
        </div>

        <div>
          <label className="block text-[11px] text-[#9BA4B4] mb-1">
            Default REVIEWER Model
          </label>
          {cfg.provider === "ollama" && availableModels.length > 0 ? (
            <select
              value={reviewerModel}
              onChange={(e) => setReviewerModel(e.target.value)}
              className="w-full rounded border border-[#232933] bg-[#0B0D10] px-2.5 py-1.5 font-mono text-xs"
            >
              {availableModels.map((m) => (
                <option key={m.name} value={m.name}>
                  {m.name} ({formatBytes(m.size_bytes)})
                </option>
              ))}
            </select>
          ) : (
            <input
              type="text"
              value={reviewerModel}
              onChange={(e) => setReviewerModel(e.target.value)}
              className="w-full rounded border border-[#232933] bg-[#0B0D10] px-2.5 py-1.5 font-mono text-xs"
            />
          )}
        </div>
      </div>

      {cfg.provider === "ollama" && availableModels.length > 0 && (
        <div className="pt-2 border-t border-[#232933]">
          <div className="text-[11px] font-mono text-[#667085] mb-1.5">
            Discovered Local Ollama Models ({availableModels.length})
          </div>
          <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
            {availableModels.map((m) => {
              const loaded = loadedModels.some((l) => l.name === m.name);
              return (
                <span
                  key={m.name}
                  className={`px-2 py-0.5 rounded border text-[11px] font-mono ${
                    loaded
                      ? "border-[#10B981]/50 bg-[#10B981]/10 text-[#34D399]"
                      : "border-[#232933] bg-[#171B22] text-[#CBD5E1]"
                  }`}
                >
                  {m.name} · {formatBytes(m.size_bytes)}
                  {loaded ? " [VRAM]" : ""}
                </span>
              );
            })}
          </div>
        </div>
      )}

      <div className="flex justify-end pt-1">
        <button
          type="button"
          disabled={saving}
          onClick={() => onSaveDefaults(builderModel, reviewerModel)}
          className="px-3 py-1 rounded bg-[#1F242D] border border-[#2E3644] text-xs hover:border-[#38BDF8] cursor-pointer"
        >
          Save Defaults
        </button>
      </div>
    </div>
  );
}
