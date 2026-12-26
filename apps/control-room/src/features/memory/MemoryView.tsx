import { useCallback, useEffect, useState, type FormEvent } from "react";
import { StatusBadge, formatRelativeTime } from "../../components/StatusBadge";
import { apiClient } from "../../services/apiClient";
import type { MemoryEntry } from "../../types/api";

export function MemoryView() {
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

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-lg font-semibold tracking-tight">
          Controlled Shared &amp; Private Agent Memory
        </h1>
        <p className="text-xs text-[#9BA4B4]">
          Curate approved shared project memory separately from role-isolated private agent working notes
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Create Curated Memory Form */}
        <form
          onSubmit={handleCreate}
          className="lg:col-span-4 rounded-md border border-[#232933] bg-[#111419] p-4 space-y-3 h-fit"
        >
          <h2 className="text-xs font-mono uppercase tracking-wider text-[#9BA4B4]">
            Add Memory Entry
          </h2>

          <div>
            <label className="block text-xs text-[#9BA4B4] mb-1">Scope</label>
            <select
              value={scope}
              onChange={(e) =>
                setScope(e.target.value as "project_shared" | "agent_private")
              }
              className="w-full rounded border border-[#232933] bg-[#0B0D10] px-2.5 py-1.5 text-xs"
            >
              <option value="project_shared">
                Shared Project Memory (Both Agents)
              </option>
              <option value="agent_private">
                Private Agent Memory (Role-Isolated)
              </option>
            </select>
          </div>

          {scope === "agent_private" && (
            <div>
              <label className="block text-xs text-[#9BA4B4] mb-1">
                Owner Agent
              </label>
              <select
                value={ownerAgent}
                onChange={(e) => setOwnerAgent(e.target.value)}
                className="w-full rounded border border-[#232933] bg-[#0B0D10] px-2.5 py-1.5 text-xs"
              >
                <option value="builder">BUILDER (builder)</option>
                <option value="reviewer">REVIEWER (reviewer)</option>
              </select>
            </div>
          )}

          <div>
            <label className="block text-xs text-[#9BA4B4] mb-1">Category</label>
            <select
              value={category}
              onChange={(e) =>
                setCategory(e.target.value as MemoryEntry["category"])
              }
              className="w-full rounded border border-[#232933] bg-[#0B0D10] px-2.5 py-1.5 text-xs"
            >
              <option value="architecture_decision">Architecture Decision</option>
              <option value="project_convention">Project Convention</option>
              <option value="approved_lesson">Approved Lesson</option>
              <option value="defect_pattern">Defect Pattern</option>
              <option value="working_note">Working Note (30d TTL)</option>
            </select>
          </div>

          <div>
            <label className="block text-xs text-[#9BA4B4] mb-1">Title</label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g., Always invoke npm.cmd on Windows PowerShell"
              className="w-full rounded border border-[#232933] bg-[#0B0D10] px-3 py-1.5 text-xs"
              required
            />
          </div>

          <div>
            <label className="block text-xs text-[#9BA4B4] mb-1">Content</label>
            <textarea
              rows={3}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="Concise, actionable engineering rule or context..."
              className="w-full rounded border border-[#232933] bg-[#0B0D10] px-3 py-1.5 text-xs"
              required
            />
          </div>

          <div>
            <label className="block text-xs text-[#9BA4B4] mb-1">
              Tags (comma-separated)
            </label>
            <input
              type="text"
              value={tags}
              onChange={(e) => setTags(e.target.value)}
              placeholder="windows, rust, testing"
              className="w-full rounded border border-[#232933] bg-[#0B0D10] px-3 py-1.5 text-xs font-mono"
            />
          </div>

          <button
            type="submit"
            className="w-full py-1.5 rounded bg-[#38BDF8] text-[#0B0D10] font-semibold text-xs hover:bg-[#7DD3FC] cursor-pointer"
          >
            Store Memory
          </button>
        </form>

        {/* Memory List */}
        <div className="lg:col-span-8 space-y-3">
          <div className="rounded-md border border-[#232933] bg-[#111419] p-3 flex flex-wrap gap-2">
            <select
              value={scopeFilter}
              onChange={(e) => setScopeFilter(e.target.value)}
              className="rounded border border-[#232933] bg-[#0B0D10] px-2.5 py-1.5 text-xs"
            >
              <option value="all">All Scopes</option>
              <option value="project_shared">Shared Project Memory</option>
              <option value="agent_private">Private Agent Memory</option>
            </select>
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search memory titles, content, or tags..."
              className="flex-1 rounded border border-[#232933] bg-[#0B0D10] px-3 py-1.5 text-xs"
            />
          </div>

          <div className="space-y-2.5">
            {entries.length === 0 ? (
              <div className="rounded-md border border-[#232933] bg-[#111419] p-6 text-center text-xs text-[#667085]">
                No memory entries stored yet.
              </div>
            ) : (
              entries.map((entry) => (
                <div
                  key={entry.id}
                  className="rounded-md border border-[#232933] bg-[#111419] p-3.5 space-y-2 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-[#E6EAF0]">
                        {entry.title}
                      </span>
                      <StatusBadge
                        status={entry.approved ? "approved" : "pending"}
                      />
                      <span className="px-2 py-0.5 rounded bg-[#171B22] border border-[#232933] font-mono text-[10px] text-[#9BA4B4]">
                        {entry.scope}
                        {entry.owner_agent_id
                          ? `:${entry.owner_agent_id}`
                          : ""}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {!entry.approved && (
                        <button
                          type="button"
                          onClick={() => handleApprove(entry.id)}
                          className="px-2 py-0.5 rounded bg-[#10B981]/15 border border-[#10B981]/40 text-[#34D399] text-[11px] cursor-pointer"
                        >
                          Promote &amp; Approve
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleDelete(entry.id)}
                        className="px-2 py-0.5 rounded bg-[#EF4444]/10 border border-[#EF4444]/35 text-[#F87171] text-[11px] cursor-pointer"
                      >
                        Delete
                      </button>
                    </div>
                  </div>

                  <p className="text-[#CBD5E1] whitespace-pre-line">
                    {entry.content}
                  </p>
                  <div className="flex flex-wrap items-center justify-between text-[11px] font-mono text-[#667085]">
                    <span>
                      category: {entry.category}
                      {entry.tags.length > 0
                        ? ` · tags: ${entry.tags.join(", ")}`
                        : ""}
                    </span>
                    <span>
                      updated {formatRelativeTime(entry.updated_at)}
                      {entry.last_accessed_at
                        ? ` · retrieved ${formatRelativeTime(
                            entry.last_accessed_at
                          )}`
                        : ""}
                    </span>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
