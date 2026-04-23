import { useMemo } from "react";
import { X, FileCode2, Loader2, ArrowLeft } from "lucide-react";

interface GitDiffViewProps {
  filePath: string;
  diff: string | null;
  loading: boolean;
  onClose: () => void;
}

interface DiffLine {
  type: "add" | "delete" | "hunk" | "header" | "normal";
  content: string;
}

function parseDiff(diffText: string): DiffLine[] {
  const lines: DiffLine[] = [];
  for (const raw of diffText.split("\n")) {
    if (raw.startsWith("diff --git")) {
      lines.push({ type: "header", content: raw });
    } else if (raw.startsWith("@@")) {
      lines.push({ type: "hunk", content: raw });
    } else if (raw.startsWith("+")) {
      lines.push({ type: "add", content: raw });
    } else if (raw.startsWith("-")) {
      lines.push({ type: "delete", content: raw });
    } else {
      lines.push({ type: "normal", content: raw });
    }
  }
  return lines;
}

const LINE_STYLES: Record<DiffLine["type"], React.CSSProperties> = {
  add: {
    color: "var(--success)",
    backgroundColor: "rgba(16, 185, 129, 0.08)",
  },
  delete: {
    color: "var(--danger)",
    backgroundColor: "rgba(244, 63, 94, 0.08)",
  },
  hunk: {
    color: "#93c5fd",
    backgroundColor: "rgba(59, 130, 246, 0.08)",
  },
  header: {
    color: "var(--warning)",
    backgroundColor: "rgba(245, 158, 11, 0.06)",
  },
  normal: {
    color: "var(--text-primary)",
    backgroundColor: "transparent",
  },
};

export function GitDiffView({ filePath, diff, loading, onClose }: GitDiffViewProps) {
  const lines = useMemo(() => (diff ? parseDiff(diff) : []), [diff]);

  const fileName = filePath.split(/[/\\]/).pop() ?? filePath;

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-border bg-bg-secondary shrink-0">
        <ArrowLeft size={12} className="cursor-pointer text-text-secondary hover:text-text-primary shrink-0" onClick={onClose} />
        <FileCode2 size={14} className="text-text-secondary shrink-0" />
        <span className="text-[12px] font-medium text-text-primary truncate flex-1">
          {fileName}
        </span>
        <button
          onClick={onClose}
          className="p-0.5 rounded hover:bg-bg-tertiary text-text-tertiary hover:text-text-primary transition-colors"
          title="Close diff"
        >
          <X size={14} />
        </button>
      </div>
      <div className="overflow-auto flex-1 font-mono text-[11px] leading-[18px]">
        {loading ? (
          <div className="flex items-center justify-center py-6 text-text-tertiary">
            <Loader2 size={16} className="animate-spin mr-2" />
            <span>Loading diff...</span>
          </div>
        ) : lines.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-6 text-text-tertiary">
            <span>No diff available</span>
          </div>
        ) : (
          lines.map((line, i) => (
            <div
              key={i}
              className="px-3 whitespace-pre overflow-x-auto"
              style={LINE_STYLES[line.type]}
            >
              {line.content}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
