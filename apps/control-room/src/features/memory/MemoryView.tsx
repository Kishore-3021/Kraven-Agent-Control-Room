import { useCallback, useEffect, useState, type FormEvent } from "react";
import { StatusBadge, formatRelativeTime } from "../../components/StatusBadge";
import { MemoryIcon, SearchIcon } from "../../components/ui/Icons";
import {
  Button,
  EmptyState,
  Input,
  PageHeader,
  Select,
  Surface,
  SurfaceHeader,
  Textarea,
} from "../../components/ui/Primitives";
import { apiClient } from "../../services/apiClient";
import { useControlRoom } from "../../stores/controlRoomStore";
import type { MemoryEntry } from "../../types/api";

export function MemoryView() {
  const { state } = useControlRoom();
  const [entries, setEntries] = useState<MemoryEntry[]>([]);
  const [scopeFilter, setScopeFilter] = useState<string>("all");
  const [search, setSearch] = useState("");
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [category, setCategory] =
    useState<MemoryEntry["category"]>("architecture_decision");
  const [scope, setScope] = useState<"project_shared" | "agent_private">(
    "project_shared"
  );
  const [ownerAgent, setOwnerAgent] = useState("builder");
  const [tags, setTags] = useState("");

  const loadEntries = useCallback(async () => {
    const res = await apiClient.listMemory({
      scope: scopeFilter === "all" ? undefined : scopeFilter,
      query: search.trim() || undefined,
    });
    setEntries(res.entries);
  }, [scopeFilter, search]);

  useEffect(() => {
    void loadEntries();
  }, [loadEntries]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !content.trim()) return;
    await apiClient.createMemory({
      scope,
      owner_agent_id: scope === "agent_private" ? ownerAgent : null,
      category,
      title: title.trim(),
      content: content.trim(),
      tags: tags
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean),
    });
    setTitle("");
    setContent("");
    setTags("");
    await loadEntries();
  };

  const handleApprove = async (id: string) => {
    await apiClient.updateMemory(id, { approved: true });
    await loadEntries();
  };

  const handleDelete = async (id: string) => {
    await apiClient.deleteMemory(id);
    await loadEntries();
  };

  const agentOptions =
    state.agents.length > 0
      ? state.agents
      : [
          { id: "builder", display_name: "Builder Agent", role: "BUILDER" },
          { id: "reviewer", display_name: "Reviewer Agent", role: "REVIEWER" },
        ];

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="06 · Knowledge Governance"
        title="Shared & Role-Isolated Agent Memory"
        subtitle="Curate durable project architecture decisions and conventions separately from private agent working context. Unapproved model outputs never auto-persist as permanent shared memory."
      />

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        {/* Curated Memory Authoring Form */}
        <Surface className="xl:col-span-4 overflow-hidden">
          <SurfaceHeader
            title="Curate Memory Entry"
            subtitle="Explicit operator-governed persistence"
          />
          <form onSubmit={handleCreate} className="p-4 space-y-3.5 text-xs">
            <div>
              <label className="block text-[#D1D5DB] font-medium mb-1">
                Visibility Scope
              </label>
              <Select
                value={scope}
                onChange={(e) =>
                  setScope(e.target.value as "project_shared" | "agent_private")
                }
              >
                <option value="project_shared">
                  Shared Project Memory (All Agents)
                </option>
                <option value="agent_private">
                  Private Agent Memory (Role-Isolated)
                </option>
              </Select>
            </div>

            {scope === "agent_private" && (
              <div>
                <label className="block text-[#D1D5DB] font-medium mb-1">
                  Owner Agent
                </label>
                <Select
                  value={ownerAgent}
                  onChange={(e) => setOwnerAgent(e.target.value)}
                >
                  {agentOptions.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.display_name} (@{a.id} · {a.role})
                    </option>
                  ))}
                </Select>
              </div>
            )}

            <div>
              <label className="block text-[#D1D5DB] font-medium mb-1">
                Knowledge Category
              </label>
              <Select
                value={category}
                onChange={(e) =>
                  setCategory(e.target.value as MemoryEntry["category"])
                }
              >
                <option value="architecture_decision">
                  Architecture Decision
                </option>
                <option value="project_convention">Project Convention</option>
                <option value="approved_lesson">Approved Lesson</option>
                <option value="defect_pattern">Defect Pattern</option>
                <option value="working_note">Working Note (30d TTL)</option>
              </Select>
            </div>

            <div>
              <label className="block text-[#D1D5DB] font-medium mb-1">
                Title
              </label>
              <Input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., Use parameterized SQLx queries"
                required
              />
            </div>

            <div>
              <label className="block text-[#D1D5DB] font-medium mb-1">
                Directive Content
              </label>
              <Textarea
                rows={3}
                value={content}
                onChange={(e) => setContent(e.target.value)}
                placeholder="Concise, verifiable engineering rule or architectural invariant..."
                required
              />
            </div>

            <div>
              <label className="block text-[#D1D5DB] font-medium mb-1">
                Tags{" "}
                <span className="text-[#6B7280] font-normal">
                  (comma-separated)
                </span>
              </label>
              <Input
                type="text"
                value={tags}
                onChange={(e) => setTags(e.target.value)}
                placeholder="rust, sqlite, security"
                className="font-mono"
              />
            </div>

            <Button type="submit" variant="primary" className="w-full">
              Store Memory
            </Button>
          </form>
        </Surface>

        {/* Memory Repository Browser */}
        <div className="xl:col-span-8 space-y-3.5">
          <Surface className="p-3.5 flex flex-wrap items-center gap-2.5">
            <div className="w-52">
              <Select
                aria-label="Filter memory scope"
                value={scopeFilter}
                onChange={(e) => setScopeFilter(e.target.value)}
              >
                <option value="all">All Scopes ({entries.length})</option>
                <option value="project_shared">Shared Project Memory</option>
                <option value="agent_private">Private Agent Memory</option>
              </Select>
            </div>
            <div className="flex-1 min-w-[200px]">
              <Input
                type="text"
                leftIcon={<SearchIcon className="w-3.5 h-3.5" />}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search memory titles, content, or tags..."
              />
            </div>
          </Surface>

          {entries.length === 0 ? (
            <Surface>
              <EmptyState
                icon={<MemoryIcon className="w-5 h-5" />}
                title="No Memory Entries Stored Yet"
                description="Add an architectural decision, project convention, or defect pattern on the left to inject curated context into future agent prompts."
              />
            </Surface>
          ) : (
            <div className="space-y-2.5">
              {entries.map((entry) => (
                <Surface key={entry.id} className="p-4 space-y-2.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-[#F3F4F6] text-sm">
                        {entry.title}
                      </span>
                      <StatusBadge
                        status={entry.approved ? "approved" : "pending"}
                      />
                      <span className="px-2 py-0.5 rounded bg-[#14161D] border border-[#222530] font-mono text-[10px] text-[#C4B5FD]">
                        {entry.scope}
                        {entry.owner_agent_id ? `:@${entry.owner_agent_id}` : ""}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {!entry.approved && (
                        <Button
                          variant="success"
                          size="xs"
                          onClick={() => void handleApprove(entry.id)}
                        >
                          Promote &amp; Approve
                        </Button>
                      )}
                      <Button
                        variant="danger"
                        size="xs"
                        onClick={() => void handleDelete(entry.id)}
                      >
                        Delete
                      </Button>
                    </div>
                  </div>

                  <p className="text-[#D1D5DB] whitespace-pre-line leading-relaxed">
                    {entry.content}
                  </p>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#222530] text-[11px] font-mono text-[#6B7280]">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[#9CA3AF]">{entry.category}</span>
                      {entry.tags.map((tag) => (
                        <span
                          key={tag}
                          className="px-1.5 py-0.2 rounded bg-[#14161D] border border-[#222530] text-[#9CA3AF]"
                        >
                          #{tag}
                        </span>
                      ))}
                    </div>
                    <span className="tabular-nums">
                      updated {formatRelativeTime(entry.updated_at)}
                      {entry.expires_at
                        ? ` · expires ${formatRelativeTime(entry.expires_at)}`
                        : ""}
                    </span>
                  </div>
                </Surface>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
