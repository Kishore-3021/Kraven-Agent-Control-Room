interface DiffViewerProps {
  title: string;
  content: string;
  mimeType?: string;
}

export function DiffViewer({ title, content, mimeType }: DiffViewerProps) {
  const isDiff =
    mimeType === "text/x-diff" ||
    title.endsWith(".diff") ||
    content.startsWith("diff --git");

  const lines = content.split("\n");

  return (
    <div className="rounded-md border border-[#232933] bg-[#0D1014] overflow-hidden">
      <div className="flex items-center justify-between px-3 py-2 bg-[#141820] border-b border-[#232933]">
        <span className="text-xs font-mono text-[#E6EAF0]">{title}</span>
        <span className="text-[11px] font-mono text-[#667085] tabular-nums">
          {lines.length} lines
        </span>
      </div>
      <div className="max-h-[460px] overflow-auto text-xs font-mono leading-relaxed">
        {lines.map((line, idx) => {
          let rowClass = "text-[#CBD5E1]";
          if (isDiff) {
            if (line.startsWith("+++") || line.startsWith("---")) {
              rowClass = "text-[#9BA4B4] bg-[#141820]";
            } else if (line.startsWith("+")) {
              rowClass = "bg-[#10B981]/10 text-[#6EE7B7]";
            } else if (line.startsWith("-")) {
              rowClass = "bg-[#EF4444]/10 text-[#FCA5A5]";
            } else if (line.startsWith("@@")) {
              rowClass = "bg-[#38BDF8]/10 text-[#7DD3FC]";
            }
          }
          return (
            <div key={idx} className={`flex px-3 py-0.5 ${rowClass}`}>
              <span className="w-10 shrink-0 select-none text-[#475467] text-right pr-3 tabular-nums">
                {idx + 1}
              </span>
              <span className="whitespace-pre-wrap break-all">{line || " "}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
