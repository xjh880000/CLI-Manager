import { useState, useCallback, useRef, useEffect } from "react";
import { ChevronRight, ChevronDown, Folder, FolderOpen } from "lucide-react";
import type { FileTreeNode } from "../../stores/fileTreeStore";
import { useFileTreeStore } from "../../stores/fileTreeStore";
import { FileContextMenu } from "../git/FileContextMenu";

interface FileTreeNodeProps {
  node: FileTreeNode;
  depth: number;
  selectedPath: string | null;
  expandedPaths: Set<string>;
  clipboardPath: string | null;
  isClipboardCut: boolean;
  isRenaming: boolean;
  renamingPath: string | null;
  renamingName: string;
  onSelectFile: (path: string) => void;
  onDoubleClickFile?: (path: string) => void;
  onToggleExpand: (path: string) => void;
  onContextMenu: (e: React.MouseEvent, filePath: string, isDir: boolean) => void;
  onSetFocusedPath: (path: string) => void;
  onSetRenamingName: (name: string) => void;
  onConfirmRename: () => void;
  onCancelRename: () => void;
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

// 文件类型配置：图标颜色和 SVG
interface FileTypeInfo {
  color: string;
  icon: (props: { size: number }) => React.ReactElement;
}

const FILE_TYPES: Record<string, FileTypeInfo> = {
  // TypeScript / JavaScript
  ts: {
    color: "#3178c6",
    icon: ({ size }) => (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none">
        <rect width="16" height="16" rx="2" fill="#3178c6" />
        <text x="8" y="11.5" textAnchor="middle" fill="white" fontSize="8" fontWeight="bold" fontFamily="Arial">TS</text>
      </svg>
    ),
  },
  tsx: {
    color: "#61dafb",
    icon: ({ size }) => (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none">
        <rect width="16" height="16" rx="2" fill="#61dafb" />
        <text x="8" y="11.5" textAnchor="middle" fill="#1a1a1a" fontSize="7" fontWeight="bold" fontFamily="Arial">TSX</text>
      </svg>
    ),
  },
  js: {
    color: "#f7df1e",
    icon: ({ size }) => (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none">
        <rect width="16" height="16" rx="2" fill="#f7df1e" />
        <text x="8" y="11.5" textAnchor="middle" fill="#1a1a1a" fontSize="8" fontWeight="bold" fontFamily="Arial">JS</text>
      </svg>
    ),
  },
  jsx: {
    color: "#61dafb",
    icon: ({ size }) => (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none">
        <rect width="16" height="16" rx="2" fill="#61dafb" />
        <text x="8" y="11.5" textAnchor="middle" fill="#1a1a1a" fontSize="7" fontWeight="bold" fontFamily="Arial">JSX</text>
      </svg>
    ),
  },
  // Rust
  rs: {
    color: "#dea584",
    icon: ({ size }) => (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none">
        <rect width="16" height="16" rx="2" fill="#dea584" />
        <text x="8" y="11.5" textAnchor="middle" fill="#1a1a1a" fontSize="8" fontWeight="bold" fontFamily="Arial">RS</text>
      </svg>
    ),
  },
  // Python
  py: {
    color: "#3776ab",
    icon: ({ size }) => (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none">
        <rect width="16" height="16" rx="2" fill="#3776ab" />
        <text x="8" y="11.5" textAnchor="middle" fill="white" fontSize="8" fontWeight="bold" fontFamily="Arial">PY</text>
      </svg>
    ),
  },
  // Go
  go: {
    color: "#00add8",
    icon: ({ size }) => (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none">
        <rect width="16" height="16" rx="2" fill="#00add8" />
        <text x="8" y="11.5" textAnchor="middle" fill="white" fontSize="8" fontWeight="bold" fontFamily="Arial">GO</text>
      </svg>
    ),
  },
  // Markdown
  md: {
    color: "#519aba",
    icon: ({ size }) => (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none">
        <rect width="16" height="16" rx="2" fill="#519aba" />
        <text x="8" y="11.5" textAnchor="middle" fill="white" fontSize="7" fontWeight="bold" fontFamily="Arial">MD</text>
      </svg>
    ),
  },
  // JSON
  json: {
    color: "#f7df1e",
    icon: ({ size }) => (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none">
        <rect width="16" height="16" rx="2" fill="#f7df1e" />
        <text x="8" y="11.5" textAnchor="middle" fill="#1a1a1a" fontSize="7" fontWeight="bold" fontFamily="Arial">{ }</text>
      </svg>
    ),
  },
  // YAML / TOML
  yaml: {
    color: "#cb171e",
    icon: ({ size }) => (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none">
        <rect width="16" height="16" rx="2" fill="#cb171e" />
        <text x="8" y="11.5" textAnchor="middle" fill="white" fontSize="7" fontWeight="bold" fontFamily="Arial">YML</text>
      </svg>
    ),
  },
  yml: {
    color: "#cb171e",
    icon: ({ size }) => (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none">
        <rect width="16" height="16" rx="2" fill="#cb171e" />
        <text x="8" y="11.5" textAnchor="middle" fill="white" fontSize="7" fontWeight="bold" fontFamily="Arial">YML</text>
      </svg>
    ),
  },
  toml: {
    color: "#9c4221",
    icon: ({ size }) => (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none">
        <rect width="16" height="16" rx="2" fill="#9c4221" />
        <text x="8" y="11.5" textAnchor="middle" fill="white" fontSize="7" fontWeight="bold" fontFamily="Arial">TML</text>
      </svg>
    ),
  },
  // HTML
  html: {
    color: "#e34c26",
    icon: ({ size }) => (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none">
        <rect width="16" height="16" rx="2" fill="#e34c26" />
        <text x="8" y="11.5" textAnchor="middle" fill="white" fontSize="7" fontWeight="bold" fontFamily="Arial">HTML</text>
      </svg>
    ),
  },
  // CSS
  css: {
    color: "#1572b6",
    icon: ({ size }) => (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none">
        <rect width="16" height="16" rx="2" fill="#1572b6" />
        <text x="8" y="11.5" textAnchor="middle" fill="white" fontSize="7" fontWeight="bold" fontFamily="Arial">CSS</text>
      </svg>
    ),
  },
  // Images
  png: {
    color: "#a074c4",
    icon: ({ size }) => (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none">
        <rect width="16" height="16" rx="2" fill="#a074c4" />
        <text x="8" y="11.5" textAnchor="middle" fill="white" fontSize="7" fontWeight="bold" fontFamily="Arial">PNG</text>
      </svg>
    ),
  },
  jpg: {
    color: "#a074c4",
    icon: ({ size }) => (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none">
        <rect width="16" height="16" rx="2" fill="#a074c4" />
        <text x="8" y="11.5" textAnchor="middle" fill="white" fontSize="7" fontWeight="bold" fontFamily="Arial">JPG</text>
      </svg>
    ),
  },
  jpeg: {
    color: "#a074c4",
    icon: ({ size }) => (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none">
        <rect width="16" height="16" rx="2" fill="#a074c4" />
        <text x="8" y="11.5" textAnchor="middle" fill="white" fontSize="7" fontWeight="bold" fontFamily="Arial">JPG</text>
      </svg>
    ),
  },
  svg: {
    color: "#ffb13b",
    icon: ({ size }) => (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none">
        <rect width="16" height="16" rx="2" fill="#ffb13b" />
        <text x="8" y="11.5" textAnchor="middle" fill="#1a1a1a" fontSize="7" fontWeight="bold" fontFamily="Arial">SVG</text>
      </svg>
    ),
  },
  gif: {
    color: "#a074c4",
    icon: ({ size }) => (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none">
        <rect width="16" height="16" rx="2" fill="#a074c4" />
        <text x="8" y="11.5" textAnchor="middle" fill="white" fontSize="7" fontWeight="bold" fontFamily="Arial">GIF</text>
      </svg>
    ),
  },
  // Config / Lock
  lock: {
    color: "#666",
    icon: ({ size }) => (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none">
        <rect width="16" height="16" rx="2" fill="#666" />
        <text x="8" y="11.5" textAnchor="middle" fill="white" fontSize="7" fontWeight="bold" fontFamily="Arial">LK</text>
      </svg>
    ),
  },
  // Shell
  sh: {
    color: "#89e051",
    icon: ({ size }) => (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none">
        <rect width="16" height="16" rx="2" fill="#89e051" />
        <text x="8" y="11.5" textAnchor="middle" fill="#1a1a1a" fontSize="7" fontWeight="bold" fontFamily="Arial">SH</text>
      </svg>
    ),
  },
  bash: {
    color: "#89e051",
    icon: ({ size }) => (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none">
        <rect width="16" height="16" rx="2" fill="#89e051" />
        <text x="8" y="11.5" textAnchor="middle" fill="#1a1a1a" fontSize="7" fontWeight="bold" fontFamily="Arial">SH</text>
      </svg>
    ),
  },
  // Docker
  dockerfile: {
    color: "#2496ed",
    icon: ({ size }) => (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none">
        <rect width="16" height="16" rx="2" fill="#2496ed" />
        <text x="8" y="11.5" textAnchor="middle" fill="white" fontSize="7" fontWeight="bold" fontFamily="Arial">DK</text>
      </svg>
    ),
  },
  // Git
  gitignore: {
    color: "#f14e32",
    icon: ({ size }) => (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none">
        <rect width="16" height="16" rx="2" fill="#f14e32" />
        <text x="8" y="11.5" textAnchor="middle" fill="white" fontSize="7" fontWeight="bold" fontFamily="Arial">GI</text>
      </svg>
    ),
  },
};

// 默认文件图标
const defaultFileIcon: FileTypeInfo = {
  color: "#6c7086",
  icon: ({ size }) => (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none">
      <rect width="16" height="16" rx="2" fill="#6c7086" />
      <text x="8" y="11.5" textAnchor="middle" fill="white" fontSize="7" fontWeight="bold" fontFamily="Arial">TXT</text>
    </svg>
  ),
};

function getFileTypeInfo(filename: string): FileTypeInfo {
  const lower = filename.toLowerCase();

  // 特殊文件名
  if (lower === "dockerfile") return FILE_TYPES.dockerfile;
  if (lower === ".gitignore") return FILE_TYPES.gitignore;
  if (lower === "package-lock.json" || lower.endsWith(".lock")) return FILE_TYPES.lock;

  // 扩展名匹配
  const ext = lower.split(".").pop() || "";
  return FILE_TYPES[ext] || defaultFileIcon;
}

function FileTreeNodeItem({
  node,
  depth,
  selectedPath,
  expandedPaths,
  clipboardPath,
  isClipboardCut,
  isRenaming,
  renamingPath,
  renamingName,
  onSelectFile,
  onDoubleClickFile,
  onToggleExpand,
  onContextMenu,
  onSetFocusedPath,
  onSetRenamingName,
  onConfirmRename,
  onCancelRename,
}: FileTreeNodeProps) {
  const isSelected = selectedPath === node.path;
  const isExpanded = expandedPaths.has(node.path);
  const gitStyle = getGitStatusStyle(node.gitStatus);
  const isClipboardTarget = clipboardPath === node.path;
  const isCut = isClipboardTarget && isClipboardCut;

  // 内联重命名
  const isRenamingThis = isRenaming && renamingPath === node.path;
  const renameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isRenamingThis) {
      setTimeout(() => renameInputRef.current?.focus(), 50);
    }
  }, [isRenamingThis]);

  const handleRenameKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      onConfirmRename();
    } else if (e.key === "Escape") {
      onCancelRename();
    }
  };

  if (node.is_dir) {
    // 检查子目录是否有 Git 状态
    const hasGitChanges = node.children.some(c => c.gitStatus);
    const childCount = node.children.length;
    return (
      <div data-tree-node>
        <div
          className={`flex items-center gap-1.5 px-2 py-0.5 cursor-pointer hover:bg-bg-tertiary rounded text-[13px] select-none ${hasGitChanges ? gitStatusColors.modified?.bg || "" : ""} ${isCut ? "opacity-50" : ""}`}
          style={{ paddingLeft: `${depth * 12 + 6}px` }}
          onClick={() => {
            onToggleExpand(node.path);
            onSetFocusedPath(node.path);
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onContextMenu(e, node.path, true);
          }}
        >
          {isExpanded ? (
            <ChevronDown size={10} className="shrink-0 text-text-tertiary" />
          ) : (
            <ChevronRight size={10} className="shrink-0 text-text-tertiary" />
          )}
          {isExpanded ? (
            <FolderOpen size={14} className="shrink-0 text-[#dcb67a]" />
          ) : (
            <Folder size={14} className="shrink-0 text-[#dcb67a]" />
          )}
          {isRenamingThis ? (
            <input
              ref={renameInputRef}
              type="text"
              value={renamingName}
              onChange={(e) => onSetRenamingName(e.target.value)}
              onKeyDown={handleRenameKeyDown}
              onBlur={() => onCancelRename()}
              className="flex-1 bg-bg-primary border border-accent rounded px-1 py-0 text-[12px] text-text-primary focus:outline-none min-w-0"
              onClick={(e) => e.stopPropagation()}
            />
          ) : (
            <span className="truncate text-text-primary font-medium">{node.name}</span>
          )}
          {childCount > 0 && !isRenamingThis && (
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
                clipboardPath={clipboardPath}
                isClipboardCut={isClipboardCut}
                isRenaming={isRenaming}
                renamingPath={renamingPath}
                renamingName={renamingName}
                onSelectFile={onSelectFile}
                onDoubleClickFile={onDoubleClickFile}
                onToggleExpand={onToggleExpand}
                onContextMenu={onContextMenu}
                onSetFocusedPath={onSetFocusedPath}
                onSetRenamingName={onSetRenamingName}
                onConfirmRename={onConfirmRename}
                onCancelRename={onCancelRename}
              />
            ))}
          </div>
        )}
      </div>
    );
  }

  // 文件节点
  const filename = node.name.split(/[/\\]/).pop() || node.name;
  const fileInfo = getFileTypeInfo(filename);
  const FileIcon = fileInfo.icon;

  return (
    <div
      data-tree-node
      className={`flex items-center gap-1.5 px-2 py-0.5 cursor-pointer rounded text-[13px] select-none group ${
        isSelected ? "bg-accent/15 text-accent" : gitStyle?.bg || "hover:bg-bg-tertiary"
      } ${isCut ? "opacity-50" : ""}`}
      style={{ paddingLeft: `${depth * 12 + 6}px` }}
      onClick={() => {
        onSelectFile(node.path);
        onSetFocusedPath(node.path);
      }}
      onDoubleClick={() => {
        if (onDoubleClickFile && !node.is_dir) {
          onDoubleClickFile(node.path);
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onContextMenu(e, node.path, false);
      }}
    >
      <span className="w-2.5 shrink-0" />
      <span className="shrink-0">
        <FileIcon size={14} />
      </span>
      {isRenamingThis ? (
        <input
          ref={renameInputRef}
          type="text"
          value={renamingName}
          onChange={(e) => onSetRenamingName(e.target.value)}
          onKeyDown={handleRenameKeyDown}
          onBlur={() => onCancelRename()}
          className="flex-1 bg-bg-primary border border-accent rounded px-1 py-0 text-[12px] text-text-primary focus:outline-none min-w-0"
          onClick={(e) => e.stopPropagation()}
        />
      ) : (
        <span className={`truncate flex-1 ${gitStyle?.text || "text-text-primary"}`}>{node.name}</span>
      )}
      {gitStyle && !isRenamingThis && (
        <span className={`shrink-0 text-[10px] font-bold px-1 rounded ${gitStyle.bg} ${gitStyle.text}`}>
          {gitStyle.badge}
        </span>
      )}
      {node.additions !== undefined && node.additions >= 0 && node.deletions !== undefined && node.deletions >= 0 && (node.additions > 0 || node.deletions > 0) && !isRenamingThis && (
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
  onDoubleClickFile,
  onToggleExpand,
  projectPath,
}: {
  tree: FileTreeNode[];
  selectedPath: string | null;
  expandedPaths: Set<string>;
  onSelectFile: (path: string) => void;
  onDoubleClickFile?: (path: string) => void;
  onToggleExpand: (path: string) => void;
  projectPath?: string | null;
}) {
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; filePath: string; isDir: boolean; isRootArea?: boolean } | null>(null);
  const clipboard = useFileTreeStore((s) => s.clipboard);
  const isRenaming = useFileTreeStore((s) => s.isRenaming);
  const renamingPath = useFileTreeStore((s) => s.renamingPath);
  const renamingName = useFileTreeStore((s) => s.renamingName);
  const setFocusedPath = useFileTreeStore((s) => s.setFocusedPath);
  const setRenamingName = useFileTreeStore((s) => s.setRenamingName);
  const confirmRename = useFileTreeStore((s) => s.confirmRename);
  const cancelRename = useFileTreeStore((s) => s.cancelRename);

  const handleContextMenu = useCallback((e: React.MouseEvent, filePath: string, isDir: boolean) => {
    setContextMenu({ x: e.clientX, y: e.clientY, filePath, isDir });
  }, []);

  // 空白区域右键菜单
  const handleContainerContextMenu = useCallback((e: React.MouseEvent) => {
    // 如果点击目标是容器本身（空白区域），显示根目录上下文菜单
    if (e.target === e.currentTarget || !(e.target as HTMLElement).closest("[data-tree-node]")) {
      e.preventDefault();
      setContextMenu({ x: e.clientX, y: e.clientY, filePath: projectPath || "", isDir: true, isRootArea: true });
    }
  }, [projectPath]);

  if (tree.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-8 text-text-tertiary text-[12px]">
        <Folder size={20} className="mb-2 opacity-40" />
        <span>No files</span>
      </div>
    );
  }

  return (
    <div className="overflow-y-auto overflow-x-hidden flex-1 py-0.5" onContextMenu={handleContainerContextMenu}>
      {tree.map((node) => (
        <FileTreeNodeItem
          key={node.path}
          node={node}
          depth={0}
          selectedPath={selectedPath}
          expandedPaths={expandedPaths}
          clipboardPath={clipboard?.path || null}
          isClipboardCut={clipboard?.isCut || false}
          isRenaming={isRenaming}
          renamingPath={renamingPath}
          renamingName={renamingName}
          onSelectFile={onSelectFile}
          onDoubleClickFile={onDoubleClickFile}
          onToggleExpand={onToggleExpand}
          onContextMenu={handleContextMenu}
          onSetFocusedPath={setFocusedPath}
          onSetRenamingName={setRenamingName}
          onConfirmRename={confirmRename}
          onCancelRename={cancelRename}
        />
      ))}

      {contextMenu && (
        <FileContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          filePath={contextMenu.filePath}
          projectPath={projectPath || null}
          isDir={contextMenu.isDir}
          isRootArea={contextMenu.isRootArea}
          onClose={() => setContextMenu(null)}
        />
      )}
    </div>
  );
}
