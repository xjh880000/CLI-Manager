import { useMemo } from "react";
import { GitCommitHorizontal, Loader2, User, Hash } from "lucide-react";
import type { GitFileLogEntry } from "../../lib/types";

interface GitTimelineViewProps {
  entries: GitFileLogEntry[];
  loading: boolean;
}

function formatRelativeTime(dateStr: string): string {
  const date = new Date(dateStr);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  const diffHour = Math.floor(diffMs / 3600000);
  const diffDay = Math.floor(diffMs / 86400000);

  if (diffMin < 1) return "刚刚";
  if (diffMin < 60) return `${diffMin} 分钟前`;
  if (diffHour < 24) return `${diffHour} 小时前`;
  if (diffDay < 7) return `${diffDay} 天前`;
  if (diffDay < 30) return `${Math.floor(diffDay / 7)} 周前`;
  if (diffDay < 365) return `${Math.floor(diffDay / 30)} 个月前`;
  return `${Math.floor(diffDay / 365)} 年前`;
}

function formatDate(dateStr: string): string {
  const date = new Date(dateStr);
  return date.toLocaleDateString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}

export function GitTimelineView({ entries, loading }: GitTimelineViewProps) {
  // Group entries by date
  const groupedEntries = useMemo(() => {
    const groups: Map<string, GitFileLogEntry[]> = new Map();
    for (const entry of entries) {
      const date = formatDate(entry.author_date);
      const group = groups.get(date) ?? [];
      group.push(entry);
      groups.set(date, group);
    }
    return groups;
  }, [entries]);

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Content */}
      <div className="flex-1 overflow-y-auto">
        {loading ? (
          <div className="flex items-center justify-center py-6 text-text-tertiary">
            <Loader2 size={14} className="animate-spin mr-2" />
            <span className="text-[11px]">加载提交历史...</span>
          </div>
        ) : entries.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-6 text-text-tertiary px-4 text-center">
            <GitCommitHorizontal size={20} className="mb-1.5 opacity-40" />
            <span className="text-[11px]">暂无提交记录</span>
          </div>
        ) : (
          /* Timeline entries grouped by date */
          <div className="py-1">
            {Array.from(groupedEntries.entries()).map(([date, dateEntries]) => (
              <div key={date}>
                {/* Date group header */}
                <div className="flex items-center gap-1.5 px-3 py-1">
                  <div className="h-px flex-1 bg-border/50" />
                  <span className="text-[10px] font-medium text-text-tertiary px-1">{date}</span>
                  <div className="h-px flex-1 bg-border/50" />
                </div>

                {/* Entries */}
                {dateEntries.map((entry, idx) => {
                  const shortHash = entry.hash.slice(0, 7);
                  const isLast = idx === dateEntries.length - 1;
                  return (
                    <div key={entry.hash} className="relative pl-6 pr-3 py-1 hover:bg-bg-tertiary/20 transition-colors group">
                      {/* Timeline line */}
                      <div className="absolute left-[14px] top-2.5 bottom-0 w-px bg-border/60" style={{ display: isLast ? "none" : undefined }} />
                      {/* Timeline dot */}
                      <div className="absolute left-[11px] top-[8px] w-[6px] h-[6px] rounded-full bg-accent/60 ring-1 ring-accent/20" />

                      {/* Commit message */}
                      <div className="text-[11px] text-text-primary leading-snug font-medium mb-0.5">
                        {entry.subject}
                      </div>

                      {/* Meta row */}
                      <div className="flex items-center gap-2 text-[10px] text-text-tertiary">
                        <span className="flex items-center gap-0.5" title={entry.hash}>
                          <Hash size={8} className="shrink-0" />
                          {shortHash}
                        </span>
                        <span className="flex items-center gap-0.5" title={entry.author_name}>
                          <User size={8} className="shrink-0" />
                          {entry.author_name}
                        </span>
                        <span className="flex items-center gap-0.5" title={entry.author_date}>
                          {formatRelativeTime(entry.author_date)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
