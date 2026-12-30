import { DiffViewer } from "../../components/DiffViewer";
import { StatusBadge, formatBytes } from "../../components/StatusBadge";
import { GitBranchIcon } from "../../components/ui/Icons";
import {
  EmptyState,
  Surface,
  SurfaceHeader,
} from "../../components/ui/Primitives";
import type { ArtifactRecord, ReviewerFinding } from "../../types/api";

export function TaskArtifactsPanel({
  artifacts,
  selectedArtifactId,
  onSelectArtifact,
  artifactContent,
  latestFindings,
}: {
  artifacts: ArtifactRecord[];
  selectedArtifactId: string | null;
  onSelectArtifact: (id: string) => void;
  artifactContent: { name: string; mimeType: string; content: string } | null;
  latestFindings: ReviewerFinding[];
}) {
  const selectedArtifact =
    artifacts.find((a) => a.id === selectedArtifactId) || null;

  return (
    <div className="space-y-4">
      {latestFindings.length > 0 && (
        <Surface className="p-4 space-y-2.5">
          <div className="text-xs font-mono uppercase tracking-wider text-[#FBBF24]">
            Latest Independent Audit Findings ({latestFindings.length})
          </div>
          {latestFindings.map((f) => (
            <div
              key={f.id}
              className="rounded-md border border-[#222530] bg-[#14161D] p-3 text-xs space-y-1.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-[#F3F4F6]">
                  <span className="font-mono text-[#A78BFA] mr-2">{f.id}</span>
                  {f.title}
                </span>
                <StatusBadge status={f.severity} />
              </div>
              <p className="text-[#D1D5DB]">{f.description}</p>
              <div className="rounded bg-[#0B0C0F] border border-[#222530] p-2 font-mono text-[11px] text-[#9CA3AF]">
                <div>
                  Evidence: {f.evidence.file_path}
                  {f.evidence.line_start ? `:${f.evidence.line_start}` : ""}
                </div>
                <div className="text-[#D1D5DB] mt-0.5 break-all">
                  {f.evidence.snippet_or_output}
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px] text-[#9CA3AF]">
                <div>
                  <strong className="text-[#F3F4F6]">Fix:</strong>{" "}
                  {f.recommended_correction}
                </div>
                <div>
                  <strong className="text-[#F3F4F6]">Verify:</strong>{" "}
                  {f.verification_method}
                </div>
              </div>
            </div>
          ))}
        </Surface>
      )}

      <Surface className="overflow-hidden">
        <SurfaceHeader
          title={`Generated Artifacts & Unified Diffs (${artifacts.length})`}
          subtitle="Immutable SHA-256 verified files captured from the isolated task worktree"
        />

        {artifacts.length === 0 ? (
          <EmptyState
            icon={<GitBranchIcon className="w-5 h-5" />}
            title="No Artifacts Captured Yet"
            description="Unified git diffs, implementation reports, and test logs appear here automatically as BUILDER and REVIEWER complete attempts."
          />
        ) : (
          <div className="p-4 space-y-3">
            <div className="flex flex-wrap gap-1.5">
              {artifacts.map((art) => {
                const active = selectedArtifactId === art.id;
                return (
                  <button
                    key={art.id}
                    type="button"
                    onClick={() => onSelectArtifact(art.id)}
                    className={`px-2.5 py-1.5 rounded-md border text-[11px] font-mono transition-colors cursor-pointer flex items-center gap-2 ${
                      active
                        ? "border-[#8B5CF6] bg-[#8B5CF6]/16 text-[#F3F4F6]"
                        : "border-[#222530] bg-[#14161D] text-[#9CA3AF] hover:text-[#F3F4F6] hover:border-[#2F3342]"
                    }`}
                  >
                    <span>{art.name}</span>
                    <span className="text-[10px] text-[#6B7280] tabular-nums">
                      {formatBytes(art.size_bytes)}
                    </span>
                  </button>
                );
              })}
            </div>

            {selectedArtifact && (
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 rounded bg-[#14161D] border border-[#222530] text-[11px] font-mono text-[#9CA3AF]">
                <span>
                  type:{" "}
                  <strong className="text-[#D1D5DB]">
                    {selectedArtifact.artifact_type}
                  </strong>
                  {selectedArtifact.producer_agent_id
                    ? ` · producer: @${selectedArtifact.producer_agent_id}`
                    : ""}
                </span>
                <span className="text-[#6B7280] tabular-nums">
                  sha256:{selectedArtifact.sha256_hex.slice(0, 16)}…
                </span>
              </div>
            )}

            {artifactContent ? (
              <DiffViewer
                title={artifactContent.name}
                content={artifactContent.content}
                mimeType={artifactContent.mimeType}
              />
            ) : (
              <div className="text-xs font-mono text-[#6B7280] py-6 text-center">
                Loading artifact content...
              </div>
            )}
          </div>
        )}
      </Surface>
    </div>
  );
}
