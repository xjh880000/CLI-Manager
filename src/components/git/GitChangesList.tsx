import { useState, useMemo } from "react";
import {
  ChevronRight,
  ChevronDown,
  FileCode2,
  FilePlus,
  FileMinus,
  FileEdit,
  Folder,
  FolderOpen,
} from "lucide-react";
import type { FileTreeNode, GitFileStatus } from "../../lib/types";
import { buildFileTree } from "../../stores/gitStore";

interface GitChangesListProps {
  files: import("../../lib/types").GitFileChange[];
  selectedFile: string | null;
  onSelectFile: (filePath: string) => void;
}

const STATUS_COLORS: Record<GitFileStatus, string> = {
  added: "var(--success)",
  modified: "var(--warning)",
  deleted: "var(--danger)",
  renamed: "#a78bfa",
  untracked: "var(--text-secondary)",
  copied: "#a78bfa",
};

function getFileIcon(status?: GitFileStatus) {
  switch (status) {
    case "added":
      return <FilePlus size={14} style={{ color: STATUS_COLORS.added }} />;
    case "deleted":
      return <FileMinus size={14} style={{ color: STATUS_COLORS.deleted }} />;
    case "renamed":
    case "copied":
      return <FileCode2 size={14} style={{ color: STATUS_COLORS[status] }} />;
    default:
      return <FileEdit size={14} style={{ color: STATUS_COLORS.modified }} />;
  }
}

interface TreeNodeProps {
  node: FileTreeNode;
  depth: number;
  selectedFile: string | null;
  onSelectFile: (filePath: string) => void;
}

function TreeNodeItem({ node, depth, selectedFile, onSelectFile }: TreeNodeProps) {
  const [expanded, setExpanded] = useState(true);

  if (node.isDir) {
    const childCount = node.children?.length ?? 0;
    return (
      <div>
        <div
          className="flex items-center gap-1.5 px-2 py-1 cursor-pointer hover:bg-bg-tertiary rounded text-[13px] select-none"
          style={{ paddingLeft: `${depth * 12 + 8}px` }}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? (
            <ChevronDown size={12} className="shrink-0 text-text-tertiary" />
          ) : (
            <ChevronRight size={12} className="shrink-0 text-text-tertiary" />
          )}
          {expanded ? (
            <FolderOpen size={14} className="shrink-0 text-text-secondary" />
          ) : (
            <Folder size={14} className="shrink-0 text-text-secondary" />
          )}
          <span className="truncate text-text-primary font-medium">{node.name}</span>
          <span className="ml-auto text-[11px] text-text-tertiary shrink-0">
            {childCount}
          </span>
        </div>
        {expanded && node.children && (
          <div>
            {node.children.map((child) => (
              <TreeNodeItem
                key={child.name}
                node={child}
                depth={depth + 1}
                selectedFile={selectedFile}
                onSelectFile={onSelectFile}
              />
            ))}
          </div>
        )}
      </div>
    );
  }

  const isSelected = selectedFile === node.filePath;
  return (
    <div
      className={`flex items-center gap-1.5 px-2 py-1 cursor-pointer rounded text-[13px] select-none ${
        isSelected ? "bg-accent/15 text-accent" : "hover:bg-bg-tertiary text-text-primary"
      }`}
      style={{ paddingLeft: `${depth * 12 + 8}px` }}
      onClick={() => node.filePath && onSelectFile(node.filePath)}
    >
      <span className="w-3 shrink-0" />
      {getFileIcon(node.status)}
      <span className="truncate flex-1">{node.name}</span>
      {(node.additions ?? 0) > 0 && (
        <span className="text-[11px] font-mono shrink-0" style={{ color: "var(--success)" }}>
          +{node.additions}
        </span>
      )}
      {(node.deletions ?? 0) > 0 && (
        <span className="text-[11px] font-mono shrink-0" style={{ color: "var(--danger)" }}>
          -{node.deletions}
        </span>
      )}
    </div>
  );
}

export function GitChangesList({ files, selectedFile, onSelectFile }: GitChangesListProps) {
  const tree = useMemo(() => buildFileTree(files), [files]);

  if (files.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-8 text-text-tertiary text-[12px]">
        <FileCode2 size={24} className="mb-2 opacity-40" />
        <span>No changes</span>
      </div>
    );
  }

  return (
    <div className="overflow-y-auto overflow-x-hidden flex-1 py-1">
      {tree.map((node) => (
        <TreeNodeItem
          key={node.name}
          node={node}
          depth={0}
          selectedFile={selectedFile}
          onSelectFile={onSelectFile}
        />
      ))}
    </div>
  );
}
