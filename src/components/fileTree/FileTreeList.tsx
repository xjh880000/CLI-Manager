import { ChevronRight, ChevronDown, Folder, FolderOpen, File, FileCode } from "lucide-react";
import type { FileTreeNode } from "../../stores/fileTreeStore";

interface FileTreeNodeProps {
  node: FileTreeNode;
  depth: number;
  selectedPath: string | null;
  expandedPaths: Set<string>;
  onSelectFile: (path: string) => void;
  onToggleExpand: (path: string) => void;
}

// Git 状态颜色映射
const gitStatusColors: Record<string, { bg: string; text: string; badge: string }> = {
  modified: { bg: "bg-yellow-500/10", text: "text-yellow-500", badge: "M" },
  added: { bg: "bg-green-500/10", text: "text-green-500", badge: "A" },
  deleted: { bg: "bg-red-500/10", text: "text-red-500", badge: "D" },
  untracked: { bg: "bg-blue-500/10", text: "text-blue-500", badge: "U" },
  renamed: { bg: "bg-purple-500/10", text: "text-purple-500", badge: "R" },
};

function getGitStatusStyle(status?: string) {
  if (!status) return null;
  return gitStatusColors[status] || null;
}

function FileTreeNodeItem({
  node,
  depth,
  selectedPath,
  expandedPaths,
  onSelectFile,
  onToggleExpand,
}: FileTreeNodeProps) {
  const isSelected = selectedPath === node.path;
  const isExpanded = expandedPaths.has(node.path);
  const gitStyle = getGitStatusStyle(node.gitStatus);

  if (node.is_dir) {
    // 检查子目录是否有 Git 状态
    const hasGitChanges = node.children.some(c => c.gitStatus);
    const childCount = node.children.length;
    return (
      <div>
        <div
          className={`flex items-center gap-1.5 px-2 py-0.5 cursor-pointer hover:bg-bg-tertiary rounded text-[13px] select-none ${hasGitChanges ? gitStatusColors.modified?.bg || "" : ""}`}
          style={{ paddingLeft: `${depth * 12 + 6}px` }}
          onClick={() => onToggleExpand(node.path)}
        >
          {isExpanded ? (
            <ChevronDown size={10} className="shrink-0 text-text-tertiary" />
          ) : (
            <ChevronRight size={10} className="shrink-0 text-text-tertiary" />
          )}
          {isExpanded ? (
            <FolderOpen size={12} className="shrink-0 text-text-secondary" />
          ) : (
            <Folder size={12} className="shrink-0 text-text-secondary" />
          )}
          <span className="truncate text-text-primary">{node.name}</span>
          {childCount > 0 && (
            <span className="ml-auto text-[11px] text-text-tertiary shrink-0">{childCount}</span>
          )}
        </div>
        {isExpanded && node.children.length > 0 && (
          <div>
            {node.children.map((child) => (
              <FileTreeNodeItem
                key={child.path}
                node={child}
                depth={depth + 1}
                selectedPath={selectedPath}
                expandedPaths={expandedPaths}
                onSelectFile={onSelectFile}
                onToggleExpand={onToggleExpand}
              />
            ))}
          </div>
        )}
      </div>
    );
  }

  // 文件节点
  return (
    <div
      className={`flex items-center gap-1 px-2 py-0.5 cursor-pointer rounded text-[13px] select-none group ${
        isSelected ? "bg-accent/15 text-accent" : gitStyle?.bg || "hover:bg-bg-tertiary"
      }`}
      style={{ paddingLeft: `${depth * 12 + 6}px` }}
      onClick={() => onSelectFile(node.path)}
    >
      <span className="w-2.5 shrink-0" />
      {node.path.endsWith('.ts') || node.path.endsWith('.tsx') || node.path.endsWith('.js') || node.path.endsWith('.jsx') ? (
        <FileCode size={12} className={`shrink-0 ${gitStyle?.text || "text-text-tertiary"}`} />
      ) : (
        <File size={12} className={`shrink-0 ${gitStyle?.text || "text-text-tertiary"}`} />
      )}
      <span className={`truncate flex-1 ${gitStyle?.text || "text-text-primary"}`}>{node.name}</span>
      {gitStyle && (
        <span className={`shrink-0 text-[11px] font-bold px-1 rounded ${gitStyle.bg} ${gitStyle.text}`}>
          {gitStyle.badge}
        </span>
      )}
      {node.additions !== undefined && node.additions >= 0 && node.deletions !== undefined && node.deletions >= 0 && (node.additions > 0 || node.deletions > 0) && (
        <span className="shrink-0 text-[11px] text-text-tertiary">
          <span className="text-green-500">+{node.additions}</span>
          <span className="text-red-500 ml-0.5">-{node.deletions}</span>
        </span>
      )}
    </div>
  );
}

export function FileTreeList({
  tree,
  selectedPath,
  expandedPaths,
  onSelectFile,
  onToggleExpand,
}: {
  tree: FileTreeNode[];
  selectedPath: string | null;
  expandedPaths: Set<string>;
  onSelectFile: (path: string) => void;
  onToggleExpand: (path: string) => void;
}) {
  if (tree.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-8 text-text-tertiary text-[12px]">
        <Folder size={20} className="mb-2 opacity-40" />
        <span>No files</span>
      </div>
    );
  }

  return (
    <div className="overflow-y-auto overflow-x-hidden flex-1 py-0.5">
      {tree.map((node) => (
        <FileTreeNodeItem
          key={node.path}
          node={node}
          depth={0}
          selectedPath={selectedPath}
          expandedPaths={expandedPaths}
          onSelectFile={onSelectFile}
          onToggleExpand={onToggleExpand}
        />
      ))}
    </div>
  );
}
