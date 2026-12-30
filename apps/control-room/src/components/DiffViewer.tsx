import { useMemo, useState } from "react";
import { CopyIcon } from "./ui/Icons";

interface DiffViewerProps {
  title: string;
  content: string;
  mimeType?: string;
}

export function DiffViewer({ title, content, mimeType }: DiffViewerProps) {
  const [copied, setCopied] = useState(false);
  const [wrapLines, setWrapLines] = useState(true);

  const isDiff =
    mimeType === "text/x-diff" ||
    title.endsWith(".diff") ||
    content.startsWith("diff --git");
  const isMarkdown =
    mimeType === "text/markdown" || title.toLowerCase().endsWith(".md");

  const lines = useMemo(() => content.split("\n"), [content]);

  const diffStats = useMemo(() => {
    if (!isDiff) return null;
    let added = 0;
    let removed = 0;
    for (const line of lines) {
      if (line.startsWith("+") && !line.startsWith("+++")) added += 1;
      else if (line.startsWith("-") && !line.startsWith("---")) removed += 1;
    }
    return { added, removed };
  }, [isDiff, lines]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard?.writeText(content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable in test/headless mode
    }
  };

  return (
    <div className="rounded-lg border border-[#222530] bg-[#0B0C0F] overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 bg-[#14161D] border-b border-[#222530]">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="text-xs font-mono font-medium text-[#F3F4F6] truncate">
            {title}
          </span>
          {diffStats && (
            <span className="inline-flex items-center gap-1.5 text-[11px] font-mono tabular-nums">
              <span className="text-[#34D399]">+{diffStats.added}</span>
              <span className="text-[#F87171]">-{diffStats.removed}</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 text-[11px] font-mono">
          <span className="text-[#6B7280] tabular-nums">
            {lines.length} lines
          </span>
          <button
            type="button"
            onClick={() => setWrapLines((v) => !v)}
            className="px-2 py-0.5 rounded border border-[#2F3342] bg-[#0E0F13] text-[#9CA3AF] hover:text-[#F3F4F6] cursor-pointer"
          >
            {wrapLines ? "Wrap: On" : "Wrap: Off"}
          </button>
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[#2F3342] bg-[#0E0F13] text-[#9CA3AF] hover:text-[#F3F4F6] cursor-pointer"
          >
            <CopyIcon className="w-3 h-3" />
            <span>{copied ? "Copied" : "Copy"}</span>
          </button>
        </div>
      </div>

      <div className="max-h-[480px] overflow-auto text-xs font-mono leading-relaxed">
        {lines.map((line, idx) => {
          let rowClass = "text-[#D1D5DB]";
          if (isDiff) {
            if (line.startsWith("diff --git") || line.startsWith("index ")) {
              rowClass = "text-[#A78BFA] bg-[#14161D]/80 font-medium";
            } else if (line.startsWith("+++") || line.startsWith("---")) {
              rowClass = "text-[#9CA3AF] bg-[#14161D]";
            } else if (line.startsWith("+")) {
              rowClass = "bg-[#10B981]/10 text-[#6EE7B7]";
            } else if (line.startsWith("-")) {
              rowClass = "bg-[#EF4444]/10 text-[#FCA5A5]";
            } else if (line.startsWith("@@")) {
              rowClass = "bg-[#8B5CF6]/14 text-[#C4B5FD]";
            }
          } else if (isMarkdown) {
            if (line.startsWith("# ")) {
              rowClass = "text-[#F3F4F6] font-semibold bg-[#14161D]/70";
            } else if (line.startsWith("## ") || line.startsWith("### ")) {
              rowClass = "text-[#C4B5FD] font-semibold";
            } else if (line.trimStart().startsWith("- ") || line.trimStart().startsWith("* ")) {
              rowClass = "text-[#E5E7EB]";
            }
          }
          return (
            <div key={idx} className={`flex px-3 py-0.5 ${rowClass}`}>
              <span className="w-10 shrink-0 select-none text-[#4B5563] text-right pr-3 tabular-nums border-r border-[#1B1E27] mr-3">
                {idx + 1}
              </span>
              <span
                className={
                  wrapLines ? "whitespace-pre-wrap break-all" : "whitespace-pre"
                }
              >
                {line || " "}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
