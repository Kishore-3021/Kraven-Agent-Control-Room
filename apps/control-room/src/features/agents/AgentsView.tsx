import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  StatusBadge,
  formatRelativeTime,
  formatTimestamp,
} from "../../components/StatusBadge";
import {
  AgentsIcon,
  CheckCircleIcon,
  ShieldLockIcon,
  TerminalIcon,
} from "../../components/ui/Icons";
import {
  Button,
  EmptyState,
  Input,
  MetricCard,
  PageHeader,
  SegmentedTabs,
  Select,
  Surface,
  SurfaceHeader,
} from "../../components/ui/Primitives";
import { apiClient } from "../../services/apiClient";
import { useControlRoom } from "../../stores/controlRoomStore";
import type {
  AgentDetail,
  CatalogueSpecialist,
  EngineClass,
  ExecutionMode,
  RegisterAgentInput,
  SpecialistDomain,
  ToolExecutionRecord,
} from "../../types/api";

const DOMAIN_LABELS: Record<string, string> = {
  all: "All 9 Domains",
  software_engineering: "Software Eng",
  cybersecurity: "Cybersecurity",
  design: "Design & UX",
  qa: "Quality Assurance",
  research: "Research",
  data_ai: "Data & AI",
  business: "Business & Product",
  infrastructure: "Infrastructure",
  personal_assistance: "Personal Assist",
};

const READONLY_TOOL_PRESET = [
  "list_directory",
  "read_file",
  "search_workspace",
  "git_status",
  "git_diff",
  "run_tests",
];

const ENGINE_TOOL_PRESETS: Record<EngineClass, string[]> = {
  workspace_producer: [
    ...READONLY_TOOL_PRESET,
    "write_file",
    "apply_patch",
    "delete_file",
    "run_restricted_cmd",
  ],
  independent_auditor: [
    ...READONLY_TOOL_PRESET,
    "scan_security_patterns",
    "inspect_dependencies",
    "audit_ui_accessibility",
    "validate_schema_contract",
  ],
  research_synthesis: [
    "list_directory",
    "read_file",
    "search_workspace",
    "fetch_public_doc",
    "emit_deliverable_artifact",
  ],
  data_analytics: [
    "list_directory",
    "read_file",
    "search_workspace",
    "profile_dataset",
    "emit_deliverable_artifact",
  ],
  advisory_planning: [
    "list_directory",
    "read_file",
    "search_workspace",
    "inspect_dependencies",
    "emit_deliverable_artifact",
  ],
};

function engineExecutionMode(engine: EngineClass): ExecutionMode {
  if (engine === "workspace_producer") return "worktree_mutation";
  if (engine === "independent_auditor") return "readonly_audit";
  return "deliverable_artifact";
}

function summarizeToolArgs(args: Record<string, unknown>): string {
  const entries = Object.entries(args || {});
  if (entries.length === 0) return "no arguments";
  return entries
    .slice(0, 3)
    .map(([k, v]) => {
      const str =
        typeof v === "string"
          ? v.length > 48
            ? `${v.slice(0, 45)}...`
            : v
          : JSON.stringify(v);
      return `${k}=${str}`;
    })
    .join(" · ");
}

function ToolCallRow({ tool }: { tool: ToolExecutionRecord }) {
  const [expanded, setExpanded] = useState(false);
  const hasLongOutput = Boolean(
    tool.output_preview && tool.output_preview.split("\n").length > 3
  );

  return (
    <div className="p-3.5 text-xs space-y-1.5 hover:bg-[#14161D]/60 transition-colors">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <TerminalIcon className="w-3.5 h-3.5 text-[#A78BFA]" />
          <span className="font-mono font-semibold text-[#F3F4F6]">
            {tool.tool_name}
          </span>
          <span className="text-[10px] font-mono text-[#6B7280]">
            turn #{tool.turn_number}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <span className="font-mono text-[11px] text-[#9CA3AF] tabular-nums">
            {tool.duration_ms}ms
            {tool.exit_code !== null ? ` · exit ${tool.exit_code}` : ""}
          </span>
          <StatusBadge status={tool.status} />
        </div>
      </div>

      <div className="font-mono text-[11px] text-[#9CA3AF] break-all">
        {summarizeToolArgs(tool.arguments_redacted)}
      </div>

      {tool.output_preview && (
        <div className="space-y-1">
          <pre
            className={`p-2.5 rounded-md bg-[#0B0C0F] border border-[#222530] text-[11px] font-mono text-[#D1D5DB] overflow-x-auto ${
              expanded ? "max-h-72" : "max-h-16 overflow-y-hidden"
            }`}
          >
            {tool.output_preview}
          </pre>
          {hasLongOutput && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="text-[11px] font-mono text-[#A78BFA] hover:text-[#C4B5FD] cursor-pointer"
            >
              {expanded ? "Collapse output" : "Expand full output"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

type WorkforceSubTab = "fleet" | "catalogue";

export function AgentsView() {
  const { state, dispatch, refreshAll } = useControlRoom();
  const [subTab, setSubTab] = useState<WorkforceSubTab>("fleet");
  const [domainFilter, setDomainFilter] = useState<string>("all");
  const [catalogue, setCatalogue] = useState<CatalogueSpecialist[]>([]);
  const [catalogueBusyId, setCatalogueBusyId] = useState<string | null>(null);
  const [detail, setDetail] = useState<AgentDetail | null>(null);
  const [loading, setLoading] = useState(false);

  const [showRegister, setShowRegister] = useState(false);
  const [regId, setRegId] = useState("");
  const [regRole, setRegRole] = useState("SECURITY_AUDITOR");
  const [regDomain, setRegDomain] = useState<SpecialistDomain>("cybersecurity");
  const [regEngine, setRegEngine] =
    useState<EngineClass>("independent_auditor");
  const [regName, setRegName] = useState("");
  const [regDesc, setRegDesc] = useState("");
  const [regCaps, setRegCaps] = useState("security_audit, owasp");
  const [regDirective, setRegDirective] = useState("");
  const [regError, setRegError] = useState<string | null>(null);
  const [regBusy, setRegBusy] = useState(false);

  const loadCatalogue = useCallback(() => {
    apiClient
      .getSpecialistCatalogue()
      .then((res) => setCatalogue(res.specialists))
      .catch(() => null);
  }, []);

  useEffect(() => {
    loadCatalogue();
  }, [loadCatalogue, state.agents.length]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    apiClient
      .getAgentDetail(state.selectedAgentId)
      .then((res) => {
        if (active) setDetail(res);
      })
      .catch(() => {
        if (active) setDetail(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [state.selectedAgentId, state.latestEventSeq]);

  const agent = detail?.agent;

  const filteredFleet = useMemo(
    () =>
      state.agents.filter((a) =>
        domainFilter === "all"
          ? true
          : (a.domain || "software_engineering") === domainFilter
      ),
    [domainFilter, state.agents]
  );

  const filteredCatalogue = useMemo(
    () =>
      catalogue.filter((c) =>
        domainFilter === "all" ? true : c.domain === domainFilter
      ),
    [catalogue, domainFilter]
  );

  const perfMetrics = useMemo(() => {
    const history = detail?.execution_history || [];
    const tools = detail?.recent_tools || [];
    const totalAttempts = history.length;
    const succeeded = history.filter((h) =>
      ["succeeded", "completed", "pass"].includes(h.status.toLowerCase())
    ).length;
    const successRate =
      totalAttempts > 0 ? Math.round((succeeded / totalAttempts) * 100) : null;
    const avgTurns =
      totalAttempts > 0
        ? (
            history.reduce((sum, h) => sum + h.turn_count, 0) / totalAttempts
          ).toFixed(1)
        : "0.0";
    const avgToolMs =
      tools.length > 0
        ? Math.round(
            tools.reduce((sum, t) => sum + t.duration_ms, 0) / tools.length
          )
        : 0;
    return {
      totalAttempts,
      succeeded,
      successRate,
      avgTurns,
      toolCount: tools.length,
      avgToolMs,
    };
  }, [detail]);

  const handleActivateSpecialist = async (specialistId: string) => {
    setCatalogueBusyId(specialistId);
    try {
      const activated =
        await apiClient.activateCatalogueSpecialist(specialistId);
      await refreshAll();
      loadCatalogue();
      setSubTab("fleet");
      dispatch({ type: "NAVIGATE", section: "agents", agentId: activated.id });
    } finally {
      setCatalogueBusyId(null);
    }
  };

  const handleActivateFlagships = async () => {
    setCatalogueBusyId("__flagships__");
    try {
      await apiClient.activateFlagshipWorkforce();
      await refreshAll();
      loadCatalogue();
    } finally {
      setCatalogueBusyId(null);
    }
  };

  const handleToggleAgentEnabled = async (
    targetId: string,
    nextEnabled: boolean
  ) => {
    await apiClient.updateAgent(targetId, { enabled: nextEnabled });
    await refreshAll();
    loadCatalogue();
    const refreshed = await apiClient.getAgentDetail(targetId).catch(() => null);
    if (refreshed) setDetail(refreshed);
  };

  const handleRegisterAgent = async (e: FormEvent) => {
    e.preventDefault();
    setRegError(null);
    setRegBusy(true);
    try {
      const allowed_tools = ENGINE_TOOL_PRESETS[regEngine];
      const payload: RegisterAgentInput = {
        id: regId.trim().toLowerCase(),
        role: regRole.trim().toUpperCase(),
        display_name: regName.trim(),
        description: regDesc.trim(),
        domain: regDomain,
        engine_class: regEngine,
        execution_mode: engineExecutionMode(regEngine),
        capabilities: regCaps
          .split(",")
          .map((c) => c.trim().toLowerCase())
          .filter(Boolean),
        system_directive: regDirective.trim(),
        allowed_tools,
      };
      const created = await apiClient.registerAgent(payload);
      await refreshAll();
      loadCatalogue();
      setShowRegister(false);
      setRegId("");
      setRegName("");
      setRegDesc("");
      setSubTab("fleet");
      dispatch({ type: "NAVIGATE", section: "agents", agentId: created.id });
    } catch (err) {
      setRegError(
        err instanceof Error ? err.message : "Failed registering agent"
      );
    } finally {
      setRegBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="02 · Multi-Specialist AI Workforce"
        title="Agent Monitoring & 9-Domain Specialist Catalogue"
        subtitle="Manage active specialists across 5 execution engines and 9 operational domains. Idle specialists are zero-memory SQLite profiles; local inference runs sequentially within the 8 GB VRAM envelope."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={catalogueBusyId === "__flagships__"}
              onClick={() => void handleActivateFlagships()}
            >
              {catalogueBusyId === "__flagships__"
                ? "Activating..."
                : "Activate 9-Domain Flagships"}
            </Button>
            <Button
              variant={showRegister ? "secondary" : "primary"}
              size="sm"
              onClick={() => setShowRegister((v) => !v)}
            >
              {showRegister ? "Close Form" : "+ Register Specialist Agent"}
            </Button>
          </div>
        }
      />

      {/* Custom Specialist Registration Drawer */}
      {showRegister && (
        <Surface className="p-4">
          <form onSubmit={handleRegisterAgent} className="space-y-3.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-mono uppercase tracking-wider text-[#C4B5FD]">
                Register New Specialist Agent (Least-Privilege Enforced)
              </div>
              <span className="text-[11px] font-mono text-[#6B7280]">
                Mode auto-derived from Engine ({engineExecutionMode(regEngine)})
              </span>
            </div>

            {regError && (
              <div className="rounded-md border border-[#EF4444]/40 bg-[#EF4444]/10 p-2.5 text-[#FCA5A5]">
                {regError}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label className="block text-[#D1D5DB] font-medium mb-1">
                  Agent ID (slug)
                </label>
                <Input
                  type="text"
                  value={regId}
                  onChange={(e) => setRegId(e.target.value)}
                  placeholder="e.g., perf-auditor"
                  className="font-mono"
                  required
                />
              </div>
              <div>
                <label className="block text-[#D1D5DB] font-medium mb-1">
                  Display Name
                </label>
                <Input
                  type="text"
                  value={regName}
                  onChange={(e) => setRegName(e.target.value)}
                  placeholder="e.g., Performance Auditor"
                  required
                />
              </div>
              <div>
                <label className="block text-[#D1D5DB] font-medium mb-1">
                  Operational Domain
                </label>
                <Select
                  value={regDomain}
                  onChange={(e) =>
                    setRegDomain(e.target.value as SpecialistDomain)
                  }
                >
                  {Object.entries(DOMAIN_LABELS)
                    .filter(([k]) => k !== "all")
                    .map(([k, label]) => (
                      <option key={k} value={k}>
                        {label}
                      </option>
                    ))}
                </Select>
              </div>
              <div>
                <label className="block text-[#D1D5DB] font-medium mb-1">
                  Execution Engine
                </label>
                <Select
                  value={regEngine}
                  onChange={(e) => {
                    const nextEng = e.target.value as EngineClass;
                    setRegEngine(nextEng);
                    if (nextEng === "workspace_producer") setRegRole("BUILDER");
                    else if (nextEng === "independent_auditor")
                      setRegRole("SECURITY_AUDITOR");
                    else if (nextEng === "research_synthesis")
                      setRegRole("TECHNICAL_RESEARCHER");
                    else if (nextEng === "data_analytics")
                      setRegRole("DATA_ANALYST");
                    else setRegRole("PRODUCT_STRATEGIST");
                  }}
                >
                  <option value="independent_auditor">
                    Independent Auditor (Read-Only + Scanners)
                  </option>
                  <option value="workspace_producer">
                    Workspace Producer (Isolated Worktree)
                  </option>
                  <option value="research_synthesis">
                    Research &amp; Synthesis (Citation Grounded)
                  </option>
                  <option value="data_analytics">
                    Data &amp; AI Analytics (Deterministic Profiling)
                  </option>
                  <option value="advisory_planning">
                    Advisory &amp; Planning (Structured Deliverable)
                  </option>
                </Select>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <label className="block text-[#D1D5DB] font-medium mb-1">
                  Role Code
                </label>
                <Input
                  type="text"
                  value={regRole}
                  onChange={(e) => setRegRole(e.target.value)}
                  className="font-mono"
                  required
                />
              </div>
              <div className="md:col-span-2">
                <label className="block text-[#D1D5DB] font-medium mb-1">
                  Capabilities (comma-separated tags for auto-matching)
                </label>
                <Input
                  type="text"
                  value={regCaps}
                  onChange={(e) => setRegCaps(e.target.value)}
                  placeholder="performance, profiling, rust, latency"
                  className="font-mono"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block text-[#D1D5DB] font-medium mb-1">
                  Role Description
                </label>
                <Input
                  type="text"
                  value={regDesc}
                  onChange={(e) => setRegDesc(e.target.value)}
                  placeholder="Audits patches for algorithmic regressions and missing benchmarks."
                  required
                />
              </div>
              <div>
                <label className="block text-[#D1D5DB] font-medium mb-1">
                  Specialist System Directive
                </label>
                <Input
                  type="text"
                  value={regDirective}
                  onChange={(e) => setRegDirective(e.target.value)}
                  placeholder="Require Big-O justification and reproducible benchmark output."
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-mono text-[11px] text-[#6B7280] mr-1">
                  Engine Tools:
                </span>
                {ENGINE_TOOL_PRESETS[regEngine].map((tool) => (
                  <span
                    key={tool}
                    className="px-2 py-0.5 rounded bg-[#14161D] border border-[#222530] font-mono text-[10px] text-[#9CA3AF]"
                  >
                    {tool}
                  </span>
                ))}
              </div>
              <Button type="submit" variant="primary" disabled={regBusy}>
                {regBusy ? "Registering..." : "Register Agent"}
              </Button>
            </div>
          </form>
        </Surface>
      )}

      {/* Workforce View Switcher + 9-Domain Filter Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedTabs<WorkforceSubTab>
          active={subTab}
          onChange={setSubTab}
          tabs={[
            {
              id: "fleet",
              label: "Registered Workforce",
              count: state.agents.length,
            },
            {
              id: "catalogue",
              label: "9-Domain Specialist Catalogue",
              count: catalogue.length || 22,
            },
          ]}
        />

        <div className="flex flex-wrap items-center gap-1">
          {Object.entries(DOMAIN_LABELS).map(([key, label]) => {
            const active = domainFilter === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setDomainFilter(key)}
                className={`px-2.5 py-1 rounded-md text-[11px] font-mono transition-colors cursor-pointer ${
                  active
                    ? "bg-[#8B5CF6]/20 text-[#DDD6FE] border border-[#8B5CF6]/45"
                    : "bg-[#0E0F13] text-[#9CA3AF] hover:text-[#F3F4F6] border border-[#222530]"
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      {/* TAB A: 9-Domain Vetted Specialist Catalogue */}
      {subTab === "catalogue" ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
          {filteredCatalogue.length === 0 ? (
            <Surface className="md:col-span-2 xl:col-span-3">
              <EmptyState
                icon={<AgentsIcon className="w-5 h-5" />}
                title="Catalogue Hydrating"
                description="Connect to the Rust Control Plane to browse all 22 vetted specialists across 9 domains."
              />
            </Surface>
          ) : (
            filteredCatalogue.map((spec) => (
              <Surface
                key={spec.id}
                className="p-4 flex flex-col justify-between gap-3"
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-sm font-semibold text-[#F3F4F6] truncate">
                          {spec.display_name}
                        </span>
                        {spec.flagship && (
                          <span className="px-1.5 py-0.2 rounded text-[9px] font-mono uppercase bg-[#8B5CF6]/16 text-[#C4B5FD] border border-[#8B5CF6]/35">
                            Flagship
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] font-mono text-[#A78BFA] mt-0.5">
                        @{spec.id} · {DOMAIN_LABELS[spec.domain] || spec.domain}
                      </div>
                    </div>
                    <StatusBadge
                      status={
                        spec.registered
                          ? spec.enabled
                            ? "approved"
                            : "paused"
                          : spec.default_privacy_level
                      }
                    />
                  </div>

                  <p className="text-xs text-[#9CA3AF] leading-relaxed">
                    {spec.description}
                  </p>

                  <div className="flex flex-wrap gap-1 pt-1">
                    <span className="px-1.5 py-0.5 rounded bg-[#14161D] border border-[#2F3342] text-[10px] font-mono text-[#DDD6FE]">
                      engine: {spec.engine_class}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-[#14161D] border border-[#222530] text-[10px] font-mono text-[#9CA3AF]">
                      mode: {spec.execution_mode}
                    </span>
                    {spec.default_privacy_level === "restricted_local" && (
                      <span className="px-1.5 py-0.5 rounded bg-[#8B5CF6]/14 border border-[#8B5CF6]/35 text-[10px] font-mono text-[#C4B5FD]">
                        local-first
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap gap-1">
                    {spec.capabilities.slice(0, 5).map((cap) => (
                      <span
                        key={cap}
                        className="px-1.5 py-0.2 rounded bg-[#0B0C0F] border border-[#222530] text-[10px] font-mono text-[#6B7280]"
                      >
                        #{cap}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="pt-2.5 border-t border-[#222530] flex items-center justify-between gap-2">
                  <span className="text-[11px] font-mono text-[#6B7280] tabular-nums">
                    {spec.allowed_tools.length} permitted tools
                  </span>
                  {spec.registered && spec.enabled ? (
                    <Button
                      variant="secondary"
                      size="xs"
                      icon={<CheckCircleIcon className="w-3.5 h-3.5 text-[#34D399]" />}
                      onClick={() => {
                        setSubTab("fleet");
                        dispatch({
                          type: "NAVIGATE",
                          section: "agents",
                          agentId: spec.id,
                        });
                      }}
                    >
                      Active · Inspect
                    </Button>
                  ) : (
                    <Button
                      variant="primary"
                      size="xs"
                      disabled={catalogueBusyId === spec.id}
                      onClick={() => void handleActivateSpecialist(spec.id)}
                    >
                      {catalogueBusyId === spec.id
                        ? "Activating..."
                        : spec.registered
                          ? "Re-Enable"
                          : "Activate Specialist"}
                    </Button>
                  )}
                </div>
              </Surface>
            ))
          )}
        </div>
      ) : (
        <>
          {/* TAB B: Registered Fleet Roster Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {filteredFleet.map((a) => {
              const selected = a.id === state.selectedAgentId;
              const isEnabled = a.enabled !== false;
              return (
                <button
                  key={a.id}
                  type="button"
                  onClick={() =>
                    dispatch({
                      type: "NAVIGATE",
                      section: "agents",
                      agentId: a.id,
                    })
                  }
                  className={`text-left rounded-lg border p-3.5 transition-colors cursor-pointer ${
                    selected
                      ? "bg-[#14161D] border-[#8B5CF6] shadow-xs"
                      : "bg-[#0E0F13] border-[#222530] hover:border-[#2F3342] hover:bg-[#14161D]/60"
                  } ${!isEnabled ? "opacity-60" : ""}`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-[#F3F4F6] truncate">
                        {a.display_name}
                      </div>
                      <div className="text-[11px] font-mono text-[#A78BFA] truncate mt-0.5">
                        @{a.id} ·{" "}
                        {DOMAIN_LABELS[a.domain || "software_engineering"] ||
                          a.role}
                      </div>
                    </div>
                    <StatusBadge status={isEnabled ? a.status : "paused"} />
                  </div>
                  <p className="text-xs text-[#9CA3AF] line-clamp-1 mt-2">
                    {a.description}
                  </p>
                  <div className="mt-2 pt-2 border-t border-[#222530]/80 flex items-center justify-between text-[10px] font-mono text-[#6B7280]">
                    <span>{a.engine_class || "workspace_producer"}</span>
                    {a.verified_pass_rate !== null &&
                    a.verified_pass_rate !== undefined ? (
                      <span className="text-[#34D399] tabular-nums">
                        {Math.round(a.verified_pass_rate * 100)}% eval pass
                      </span>
                    ) : (
                      <span>{a.allowed_tools.length} tools</span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          {loading && !detail ? (
            <Surface className="p-8 text-center text-xs font-mono text-[#9CA3AF]">
              Hydrating agent operational telemetry...
            </Surface>
          ) : agent && detail ? (
            <div className="space-y-4">
              {/* Selected Agent Performance KPIs */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <MetricCard
                  label="Recorded Attempts"
                  value={perfMetrics.totalAttempts}
                  subtext={`${perfMetrics.succeeded} completed cleanly`}
                  accent="violet"
                />
                <MetricCard
                  label="Attempt / Eval Pass Rate"
                  value={
                    agent.verified_pass_rate !== null &&
                    agent.verified_pass_rate !== undefined
                      ? `${Math.round(agent.verified_pass_rate * 100)}%`
                      : perfMetrics.successRate !== null
                        ? `${perfMetrics.successRate}%`
                        : "—"
                  }
                  subtext={
                    agent.verified_pass_rate !== null &&
                    agent.verified_pass_rate !== undefined
                      ? "Verified benchmark scorecard"
                      : "From SQLite task_attempts"
                  }
                  accent="emerald"
                />
                <MetricCard
                  label="Avg Turns / Run"
                  value={perfMetrics.avgTurns}
                  subtext={`Engine: ${agent.engine_class || "workspace_producer"}`}
                  accent="default"
                />
                <MetricCard
                  label="Recent Tool Calls"
                  value={perfMetrics.toolCount}
                  subtext={
                    perfMetrics.toolCount > 0
                      ? `Avg ${perfMetrics.avgToolMs}ms execution`
                      : "Zero tool invocations"
                  }
                  accent="default"
                />
              </div>

              {/* Identity, Capabilities & Current Assignment */}
              <Surface className="p-4 grid grid-cols-1 lg:grid-cols-12 gap-4">
                <div className="lg:col-span-8 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <AgentsIcon className="w-4 h-4 text-[#A78BFA]" />
                      <h2 className="text-base font-semibold text-[#F3F4F6]">
                        {agent.display_name}
                      </h2>
                      <StatusBadge
                        status={
                          agent.enabled === false ? "paused" : agent.status
                        }
                      />
                      <span className="text-xs font-mono text-[#6B7280]">
                        @{agent.id} · {agent.role}
                      </span>
                    </div>

                    {!["builder", "reviewer"].includes(agent.id) && (
                      <Button
                        variant="secondary"
                        size="xs"
                        disabled={agent.status === "executing"}
                        onClick={() =>
                          void handleToggleAgentEnabled(
                            agent.id,
                            agent.enabled === false
                          )
                        }
                      >
                        {agent.enabled === false
                          ? "Enable Specialist"
                          : "Disable Specialist"}
                      </Button>
                    )}
                  </div>

                  <p className="text-xs text-[#9CA3AF] leading-relaxed">
                    {agent.description}
                  </p>

                  {agent.system_directive && (
                    <div className="rounded-md bg-[#14161D] border border-[#222530] p-2.5 text-xs text-[#D1D5DB]">
                      <span className="font-mono text-[10px] uppercase tracking-wider text-[#A78BFA] block mb-0.5">
                        Specialist Mandate
                      </span>
                      {agent.system_directive}
                    </div>
                  )}

                  {agent.capabilities && agent.capabilities.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] font-mono text-[#6B7280]">
                        Capabilities:
                      </span>
                      {agent.capabilities.map((cap) => (
                        <span
                          key={cap}
                          className="px-2 py-0.5 rounded bg-[#8B5CF6]/12 border border-[#8B5CF6]/30 text-[10px] font-mono text-[#C4B5FD]"
                        >
                          #{cap}
                        </span>
                      ))}
                    </div>
                  )}

                  {agent.file_scope_globs &&
                    agent.file_scope_globs.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono text-[#FCD34D]">
                        <ShieldLockIcon className="w-3.5 h-3.5" />
                        <span>
                          Write Scope Containment:{" "}
                          {agent.file_scope_globs.join(", ")}
                        </span>
                      </div>
                    )}

                  <div className="pt-1">
                    <div className="text-[11px] font-mono uppercase tracking-wider text-[#6B7280] mb-1.5">
                      Enforced Least-Privilege Tool Allowlist (
                      {agent.allowed_tools.length})
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {agent.allowed_tools.map((tool) => (
                        <span
                          key={tool}
                          className="px-2 py-0.5 rounded-md bg-[#14161D] border border-[#222530] text-[11px] font-mono text-[#D1D5DB]"
                        >
                          {tool}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="lg:col-span-4 rounded-lg border border-[#222530] bg-[#14161D] p-3.5 text-xs space-y-2">
                  <div className="text-[10px] font-mono uppercase tracking-wider text-[#A78BFA]">
                    Live Execution Binding
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#6B7280]">Domain / Mode</span>
                    <span className="font-mono text-[#D1D5DB] truncate">
                      {agent.domain || "software_engineering"} ·{" "}
                      {agent.execution_mode || "worktree_mutation"}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#6B7280]">Assigned Task</span>
                    {agent.current_task_id ? (
                      <button
                        type="button"
                        onClick={() =>
                          dispatch({
                            type: "NAVIGATE",
                            section: "tasks",
                            taskId: agent.current_task_id,
                          })
                        }
                        className="font-mono text-[#C4B5FD] hover:underline cursor-pointer"
                      >
                        {agent.current_task_id.slice(0, 16)}
                      </button>
                    ) : (
                      <span className="font-mono text-[#9CA3AF]">Standby</span>
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#6B7280]">Provider / Model</span>
                    <span className="font-mono text-[#F3F4F6] truncate">
                      {agent.current_provider
                        ? `${agent.current_provider}:${agent.current_model}`
                        : "Policy Dynamic"}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#6B7280]">Operation Started</span>
                    <span className="font-mono text-[#9CA3AF] tabular-nums">
                      {formatRelativeTime(agent.started_operation_at)}
                    </span>
                  </div>
                  <div className="pt-2 border-t border-[#222530]">
                    <span className="text-[#6B7280] block mb-0.5">
                      Current Operation
                    </span>
                    <span className="text-[#D1D5DB] font-mono text-[11px] break-words">
                      {agent.current_operation ||
                        "Standing by for orchestrator dispatch"}
                    </span>
                  </div>
                </div>
              </Surface>

              {/* Tool Activity + Inter-Agent Handoffs */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <Surface className="overflow-hidden">
                  <SurfaceHeader
                    title={`Recent Tool Activity (${detail.recent_tools.length})`}
                    subtitle="Sandboxed workspace & domain tool invocations"
                  />
                  <div className="max-h-96 overflow-y-auto divide-y divide-[#222530]/70">
                    {detail.recent_tools.length === 0 ? (
                      <EmptyState
                        title="No Tool Invocations Recorded"
                        description={`Tool executions by ${agent.display_name} will appear here with exit status and duration.`}
                      />
                    ) : (
                      detail.recent_tools.map((t) => (
                        <ToolCallRow key={t.id} tool={t} />
                      ))
                    )}
                  </div>
                </Surface>

                <Surface className="overflow-hidden">
                  <SurfaceHeader
                    title={`Inter-Agent Handoffs (${detail.recent_messages.length})`}
                    subtitle="Structured protocol handoffs across bounded revision cycles"
                  />
                  <div className="max-h-96 overflow-y-auto divide-y divide-[#222530]/70">
                    {detail.recent_messages.length === 0 ? (
                      <EmptyState
                        title="No Handoffs Recorded"
                        description="Structured Primary Specialist <-> Verifier protocol messages appear here during task collaboration."
                      />
                    ) : (
                      detail.recent_messages.map((m) => (
                        <div
                          key={m.id}
                          className="p-3.5 text-xs space-y-1.5 hover:bg-[#14161D]/60"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                            <span className="text-[#C4B5FD]">
                              @{m.from_agent_id} &rarr; @{m.to_agent_id} ·{" "}
                              <span className="text-[#9CA3AF]">
                                {m.message_type}
                              </span>{" "}
                              · rev {m.revision_number}
                            </span>
                            <span className="text-[#6B7280] tabular-nums">
                              {formatTimestamp(m.created_at)}
                            </span>
                          </div>
                          <p className="text-[#D1D5DB] leading-relaxed">
                            {m.summary}
                          </p>
                        </div>
                      ))
                    )}
                  </div>
                </Surface>
              </div>

              {/* Historical Attempt Execution Table */}
              <Surface className="overflow-hidden">
                <SurfaceHeader
                  title={`Attempt Execution History (${detail.execution_history.length})`}
                  subtitle="Complete audit trail of dispatched runs for this specialist"
                />
                {detail.execution_history.length === 0 ? (
                  <EmptyState
                    title="No Historical Attempts"
                    description="Assign a task targeting this specialist to record execution attempts."
                  />
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-[#14161D] text-[#6B7280] font-mono text-[11px] uppercase tracking-wider border-b border-[#222530]">
                        <tr>
                          <th className="px-4 py-2.5">Attempt</th>
                          <th className="px-4 py-2.5">Task</th>
                          <th className="px-4 py-2.5">Phase · Rev</th>
                          <th className="px-4 py-2.5">Provider:Model</th>
                          <th className="px-4 py-2.5">Turns</th>
                          <th className="px-4 py-2.5">Status</th>
                          <th className="px-4 py-2.5">Decision Summary</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#222530]/70">
                        {detail.execution_history.map((att) => (
                          <tr
                            key={att.id}
                            className="hover:bg-[#14161D]/70 transition-colors"
                          >
                            <td className="px-4 py-2.5 font-mono text-[#9CA3AF]">
                              {att.id.slice(0, 12)}
                            </td>
                            <td className="px-4 py-2.5 font-mono">
                              <button
                                type="button"
                                onClick={() =>
                                  dispatch({
                                    type: "NAVIGATE",
                                    section: "tasks",
                                    taskId: att.task_id,
                                  })
                                }
                                className="text-[#C4B5FD] hover:underline cursor-pointer"
                              >
                                {att.task_id.slice(0, 12)}
                              </button>
                            </td>
                            <td className="px-4 py-2.5 font-mono text-[#D1D5DB]">
                              {att.phase} · r{att.revision_number}
                            </td>
                            <td className="px-4 py-2.5 font-mono text-[#D1D5DB]">
                              {att.provider}:{att.model_name}
                            </td>
                            <td className="px-4 py-2.5 font-mono tabular-nums text-[#9CA3AF]">
                              {att.turn_count}
                            </td>
                            <td className="px-4 py-2.5">
                              <StatusBadge status={att.status} />
                            </td>
                            <td className="px-4 py-2.5 text-[#D1D5DB] max-w-md truncate">
                              {att.error_message || att.decision_summary || "—"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Surface>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
