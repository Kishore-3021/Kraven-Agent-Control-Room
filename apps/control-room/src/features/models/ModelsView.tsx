import { useCallback, useEffect, useState } from "react";
import { StatusBadge, formatBytes } from "../../components/StatusBadge";
import {
  CpuIcon,
  ModelsIcon,
  RefreshIcon,
  ShieldLockIcon,
} from "../../components/ui/Icons";
import {
  Button,
  EmptyState,
  Input,
  PageHeader,
  Select,
  Surface,
  SurfaceHeader,
  SwitchToggle,
} from "../../components/ui/Primitives";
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
      <PageHeader
        eyebrow="05 · Hybrid Inference Layer"
        title="Models, Providers & Routing Policy"
        subtitle="Manage Google Gemini Cloud API and Local Ollama inference bindings, privacy restrictions, fallback rules, and 8 GB VRAM concurrency."
        actions={
          notice && (
            <span className="text-xs font-mono text-[#34D399] bg-[#10B981]/10 border border-[#10B981]/30 px-3 py-1.5 rounded-md">
              {notice}
            </span>
          )
        }
      />

      {/* Side-by-Side Equal-Height Provider Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch">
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
              onProbe={() => void handleProbe(cfg.provider)}
              onSaveDefaults={(b, r) =>
                void handleSaveProviderDefaults(cfg, b, r)
              }
            />
          );
        })}
      </div>

      {/* Routing Policy & Privacy Enforcement */}
      {policy && (
        <Surface className="p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-xs font-mono uppercase tracking-wider text-[#D1D5DB]">
                Privacy-Aware Routing Policy
              </h2>
              <p className="text-xs text-[#6B7280] mt-0.5">
                Hard invariant:{" "}
                <code className="font-mono text-[#C4B5FD]">
                  restricted_local
                </code>{" "}
                workloads are permanently barred from cloud transmission or
                cloud fallback.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-mono text-[#9CA3AF]">
                VRAM Concurrency Cap:{" "}
                <strong className="text-[#F3F4F6]">
                  {policy.ollama_max_concurrent_requests}
                </strong>
              </span>
              <StatusBadge status="restricted_local" />
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
            <div className="rounded-md border border-[#222530] bg-[#14161D] p-3 flex flex-col justify-between gap-2">
              <div>
                <label className="block text-xs font-medium text-[#F3F4F6]">
                  Global Routing Mode
                </label>
                <p className="text-[11px] text-[#9CA3AF] mt-0.5">
                  Default provider selection when task override is Auto
                </p>
              </div>
              <Select
                aria-label="Global Routing Mode"
                value={policy.default_mode}
                onChange={(e) =>
                  void handleSavePolicy({
                    ...policy,
                    default_mode: e.target
                      .value as RoutingPolicy["default_mode"],
                  })
                }
              >
                <option value="hybrid_auto">
                  Hybrid Auto (Local + Cloud Review)
                </option>
                <option value="cloud_preferred">Cloud Gemini Preferred</option>
                <option value="local_only">Local Ollama Only</option>
              </Select>
            </div>

            <SwitchToggle
              checked={policy.prefer_cross_provider_review}
              onChange={(checked) =>
                void handleSavePolicy({
                  ...policy,
                  prefer_cross_provider_review: checked,
                })
              }
              title="Cross-Provider Independent Review"
              description="Route REVIEWER to Gemini when BUILDER uses local Ollama on non-restricted tasks."
            />

            <SwitchToggle
              checked={policy.allow_cloud_to_local_fallback}
              onChange={(checked) =>
                void handleSavePolicy({
                  ...policy,
                  allow_cloud_to_local_fallback: checked,
                })
              }
              title="Cloud -> Local Resilience Fallback"
              description="Fall back to local quantized Ollama when Gemini quota or connectivity is unavailable."
            />
          </div>
        </Surface>
      )}

      {/* Recorded Model Usage & Latency Table */}
      <Surface className="overflow-hidden">
        <SurfaceHeader
          title="Recorded Model Usage & Latency"
          subtitle="Aggregated strictly from persisted SQLite model_requests records"
        />
        {usage.length === 0 ? (
          <EmptyState
            icon={<ModelsIcon className="w-5 h-5" />}
            title="No Model Invocations Recorded Yet"
            description="Latency, token throughput, and cost telemetry populate automatically from real agent executions."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs font-mono">
              <thead className="bg-[#14161D] text-[#6B7280] text-[11px] uppercase tracking-wider border-b border-[#222530]">
                <tr>
                  <th className="px-4 py-2.5">Provider</th>
                  <th className="px-4 py-2.5">Model</th>
                  <th className="px-4 py-2.5">Requests (OK / Fail)</th>
                  <th className="px-4 py-2.5">Avg / Max Latency</th>
                  <th className="px-4 py-2.5">Total Tokens</th>
                  <th className="px-4 py-2.5">Cost (USD)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#222530]/70 tabular-nums">
                {usage.map((u) => (
                  <tr
                    key={`${u.provider}:${u.model_name}`}
                    className="hover:bg-[#14161D]/60"
                  >
                    <td className="px-4 py-2.5 text-[#9CA3AF]">{u.provider}</td>
                    <td className="px-4 py-2.5 text-[#F3F4F6] font-medium">
                      {u.model_name}
                    </td>
                    <td className="px-4 py-2.5 text-[#D1D5DB]">
                      {u.total_requests} ({u.succeeded_requests} /{" "}
                      {u.failed_requests})
                    </td>
                    <td className="px-4 py-2.5 text-[#D1D5DB]">
                      {u.avg_latency_ms} ms{" "}
                      <span className="text-[#6B7280]">
                        / {u.max_latency_ms} ms
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-[#C4B5FD]">
                      {u.total_tokens.toLocaleString()}
                    </td>
                    <td className="px-4 py-2.5 text-[#34D399]">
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
      </Surface>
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
  const [reviewerModel, setReviewerModel] = useState(
    cfg.default_reviewer_model
  );
  const isOllama = cfg.provider === "ollama";

  return (
    <Surface className="p-4 flex flex-col justify-between gap-4 h-full">
      <div className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="text-[10px] font-mono uppercase tracking-[0.14em] text-[#A78BFA]">
              {isOllama ? "Local Hardware Provider" : "Cloud API Provider"}
            </div>
            <h3 className="text-sm font-semibold text-[#F3F4F6] mt-0.5">
              {isOllama ? "Local Ollama Daemon" : "Google Gemini Cloud API"}
            </h3>
            <div className="text-[11px] font-mono text-[#6B7280] mt-0.5">
              {isOllama
                ? cfg.base_url || "http://127.0.0.1:11434"
                : geminiConfigured
                  ? "Server-side GEMINI_API_KEY configured (redacted)"
                  : "Server-side GEMINI_API_KEY unset in .env"}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <StatusBadge status={status} />
            <Button
              variant="secondary"
              size="xs"
              icon={<RefreshIcon className="w-3 h-3" />}
              disabled={saving}
              onClick={onProbe}
            >
              Probe
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div>
            <label className="block text-[11px] font-medium text-[#D1D5DB] mb-1">
              Default BUILDER Model
            </label>
            {isOllama && availableModels.length > 0 ? (
              <Select
                value={builderModel}
                onChange={(e) => setBuilderModel(e.target.value)}
                className="font-mono"
              >
                {availableModels.map((m) => (
                  <option key={m.name} value={m.name}>
                    {m.name} ({formatBytes(m.size_bytes)})
                  </option>
                ))}
              </Select>
            ) : (
              <Input
                type="text"
                value={builderModel}
                onChange={(e) => setBuilderModel(e.target.value)}
                className="font-mono"
              />
            )}
          </div>

          <div>
            <label className="block text-[11px] font-medium text-[#D1D5DB] mb-1">
              Default REVIEWER Model
            </label>
            {isOllama && availableModels.length > 0 ? (
              <Select
                value={reviewerModel}
                onChange={(e) => setReviewerModel(e.target.value)}
                className="font-mono"
              >
                {availableModels.map((m) => (
                  <option key={m.name} value={m.name}>
                    {m.name} ({formatBytes(m.size_bytes)})
                  </option>
                ))}
              </Select>
            ) : (
              <Input
                type="text"
                value={reviewerModel}
                onChange={(e) => setReviewerModel(e.target.value)}
                className="font-mono"
              />
            )}
          </div>
        </div>

        {isOllama ? (
          <div className="pt-3 border-t border-[#222530] space-y-2">
            <div className="flex items-center justify-between text-[11px] font-mono text-[#9CA3AF]">
              <span className="inline-flex items-center gap-1.5">
                <CpuIcon className="w-3.5 h-3.5 text-[#A78BFA]" />
                <span>Discovered Local Models ({availableModels.length})</span>
              </span>
              <span className="text-[#6B7280] tabular-nums">
                {loadedModels.length} VRAM resident
              </span>
            </div>
            {availableModels.length === 0 ? (
              <div className="text-xs text-[#6B7280]">
                No local models discovered on 127.0.0.1:11434.
              </div>
            ) : (
              <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                {availableModels.map((m) => {
                  const loaded = loadedModels.some((l) => l.name === m.name);
                  return (
                    <span
                      key={m.name}
                      className={`px-2 py-0.5 rounded-md border text-[11px] font-mono ${
                        loaded
                          ? "border-[#10B981]/45 bg-[#10B981]/12 text-[#34D399]"
                          : "border-[#222530] bg-[#14161D] text-[#D1D5DB]"
                      }`}
                    >
                      {m.name} · {formatBytes(m.size_bytes)}
                      {loaded ? " [VRAM]" : ""}
                    </span>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          <div className="pt-3 border-t border-[#222530] space-y-2">
            <div className="rounded-md border border-[#222530] bg-[#14161D] p-3 text-[11px] space-y-1.5">
              <div className="flex items-center gap-1.5 font-mono text-[#C4B5FD]">
                <ShieldLockIcon className="w-3.5 h-3.5" />
                <span>Credential & Quota Posture</span>
              </div>
              <p className="text-[#9CA3AF] leading-relaxed">
                API keys remain strictly server-side inside the Python Agent
                Runtime process and are never serialized to browser storage or
                REST responses.
              </p>
              <div className="flex flex-wrap gap-4 font-mono text-[#6B7280] pt-0.5 tabular-nums">
                <span>Timeout: {cfg.timeout_seconds}s</span>
                <span>Bounded Retries: {cfg.max_retries}</span>
                <span>Max Concurrency: {cfg.max_concurrency}</span>
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="flex items-center justify-between pt-3 border-t border-[#222530]">
        <span className="text-[11px] font-mono text-[#6B7280] tabular-nums">
          timeout {cfg.timeout_seconds}s · retries {cfg.max_retries}
        </span>
        <Button
          variant="secondary"
          size="sm"
          disabled={saving}
          onClick={() => onSaveDefaults(builderModel, reviewerModel)}
        >
          Save Defaults
        </Button>
      </div>
    </Surface>
  );
}
