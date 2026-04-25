import { useMemo, useState, useCallback } from "react";
import {
  FileCode2,
  FilePlus,
  FileMinus,
  FileEdit,
} from "lucide-react";
import type { GitFileStatus } from "../../lib/types";
import { FileContextMenu } from "./FileContextMenu";

interface GitChangesListProps {
  files: import("../../lib/types").GitFileChange[];
  selectedFile: string | null;
  onSelectFile: (filePath: string) => void;
  projectPath: string | null;
}

const STATUS_COLORS: Record<GitFileStatus, string> = {
  added: "var(--success)",
  modified: "var(--warning)",
  deleted: "var(--danger)",
  renamed: "#a78bfa",
  untracked: "var(--text-secondary)",
  copied: "#a78bfa",
};

const STATUS_ORDER: GitFileStatus[] = ["modified", "added", "deleted", "renamed", "untracked", "copied"];

function getFileIcon(status?: GitFileStatus) {
  switch (status) {
    case "added":
      return <FilePlus size={13} style={{ color: STATUS_COLORS.added }} />;
    case "deleted":
      return <FileMinus size={13} style={{ color: STATUS_COLORS.deleted }} />;
    case "renamed":
    case "copied":
      return <FileCode2 size={13} style={{ color: STATUS_COLORS[status] }} />;
    default:
      return <FileEdit size={13} style={{ color: STATUS_COLORS.modified }} />;
  }
}

function getStatusLabel(status?: GitFileStatus): string {
  switch (status) {
    case "modified": return "M";
    case "added": return "A";
    case "deleted": return "D";
    case "renamed": return "R";
    case "untracked": return "U";
    case "copied": return "C";
    default: return "?";
  }
}

export function GitChangesList({ files, selectedFile, onSelectFile, projectPath }: GitChangesListProps) {
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; filePath: string } | null>(null);

  const sortedFiles = useMemo(() => {
    return [...files].sort((a, b) => {
      const aIdx = STATUS_ORDER.indexOf(a.status);
      const bIdx = STATUS_ORDER.indexOf(b.status);
      const aOrder = aIdx >= 0 ? aIdx : STATUS_ORDER.length;
      const bOrder = bIdx >= 0 ? bIdx : STATUS_ORDER.length;
      if (aOrder !== bOrder) return aOrder - bOrder;
      return a.path.localeCompare(b.path);
    });
  }, [files]);

  const handleContextMenu = useCallback((e: React.MouseEvent, filePath: string) => {
    e.preventDefault();
    setContextMenu({ x: e.clientX, y: e.clientY, filePath });
  }, []);

  if (files.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-8 text-text-tertiary text-[12px]">
        <FileCode2 size={24} className="mb-2 opacity-40" />
        <span>No changes</span>
      </div>
    );
  }

  return (
    <div className="overflow-y-auto overflow-x-hidden flex-1 py-0.5">
      {sortedFiles.map((file) => {
        const isSelected = selectedFile === file.path;
        const fileName = file.path.split(/[/\\]/).pop() || file.path;
        const dirPath = file.path.includes("/") || file.path.includes("\\")
          ? file.path.replace(/[/\\][^/\\]+$/, "").split(/[/\\]/).slice(-2).join(" / ")
          : "";
        return (
          <div
            key={file.path}
            className={`flex items-center gap-1.5 px-2 py-[3px] cursor-pointer rounded text-[12px] select-none ${
              isSelected ? "bg-accent/15 text-accent" : "hover:bg-bg-tertiary text-text-primary"
            }`}
            onClick={() => onSelectFile(file.path)}
            onContextMenu={(e) => handleContextMenu(e, file.path)}
            title={file.path}
          >
            {getFileIcon(file.status)}
            <span className="truncate flex-1 min-w-0">
              <span className="font-medium">{fileName}</span>
              {dirPath && (
                <span className="text-text-tertiary ml-1.5 text-[11px]">{dirPath}</span>
              )}
            </span>
            <span
              className="shrink-0 text-[10px] font-bold w-4 h-4 flex items-center justify-center rounded"
              style={{
                backgroundColor: file.status ? `${STATUS_COLORS[file.status]}20` : undefined,
                color: file.status ? STATUS_COLORS[file.status] : undefined,
              }}
            >
              {getStatusLabel(file.status)}
            </span>
            {(file.additions ?? 0) > 0 && (
              <span className="text-[10px] font-mono shrink-0" style={{ color: "var(--success)" }}>
                +{file.additions}
              </span>
            )}
            {(file.deletions ?? 0) > 0 && (
              <span className="text-[10px] font-mono shrink-0" style={{ color: "var(--danger)" }}>
                -{file.deletions}
              </span>
            )}
          </div>
        );
      })}

      {contextMenu && (
        <FileContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          filePath={contextMenu.filePath}
          projectPath={projectPath}
          onClose={() => setContextMenu(null)}
        />
      )}
    </div>
  );
}
