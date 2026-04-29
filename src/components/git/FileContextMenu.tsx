import { useEffect, useRef, useState } from "react";
import { Copy, Clipboard, Trash2, Pencil, Check, X, FilePlus, FolderPlus } from "lucide-react";
import { toast } from "sonner";
import { useFileTreeStore } from "../../stores/fileTreeStore";

interface FileContextMenuProps {
  x: number;
  y: number;
  filePath: string;
  projectPath: string | null;
  isDir?: boolean;
  onClose: () => void;
}

export function FileContextMenu({ x, y, filePath, projectPath, isDir, onClose }: FileContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [isRenaming, setIsRenaming] = useState(false);
  const [newName, setNewName] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const [creatingType, setCreatingType] = useState<"file" | "folder" | null>(null);
  const [creatingName, setCreatingName] = useState("");
  const creatingInputRef = useRef<HTMLInputElement>(null);
  const { deleteFile, renameFile, createFile, createFolder } = useFileTreeStore();

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [onClose]);

  // ESC 关闭
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [onClose]);

  const handleCopyPath = () => {
    navigator.clipboard.writeText(filePath);
    toast.success("已复制完整路径");
    onClose();
  };

  const handleCopyRelativePath = () => {
    if (projectPath && filePath.startsWith(projectPath)) {
      const relativePath = filePath.slice(projectPath.length).replace(/^[\\/]/, "").replace(/\\/g, "/");
      navigator.clipboard.writeText(relativePath);
      toast.success("已复制相对路径");
    } else {
      navigator.clipboard.writeText(filePath);
      toast.success("已复制路径");
    }
    onClose();
  };

  const handleCopyFileName = () => {
    const fileName = filePath.split(/[/\\]/).pop() || filePath;
    navigator.clipboard.writeText(fileName);
    toast.success("已复制文件名");
    onClose();
  };

  const handleDelete = async () => {
    const fileName = filePath.split(/[/\\]/).pop() || filePath;
    if (confirm(`确定要删除 "${fileName}" 吗？`)) {
      const success = await deleteFile(filePath);
      if (success) {
        toast.success("已删除");
      } else {
        toast.error("删除失败");
      }
    }
    onClose();
  };

  const handleStartRename = () => {
    const fileName = filePath.split(/[/\\]/).pop() || "";
    setNewName(fileName);
    setIsRenaming(true);
    setTimeout(() => inputRef.current?.focus(), 50);
  };

  const handleConfirmRename = async () => {
    if (!newName.trim() || newName === filePath.split(/[/\\]/).pop()) {
      setIsRenaming(false);
      return;
    }

    // 构建新路径
    const dirPath = filePath.replace(/[/\\][^/\\]+$/, "");
    const newPath = `${dirPath}/${newName.trim()}`;

    const success = await renameFile(filePath, newPath);
    if (success) {
      toast.success("已重命名");
    } else {
      toast.error("重命名失败，文件可能已存在");
    }
    setIsRenaming(false);
    onClose();
  };

  const handleCancelRename = () => {
    setIsRenaming(false);
    onClose();
  };

  // 获取目标目录：如果是文件就取父目录，如果是目录就用当前路径
  const getTargetDir = () => {
    if (isDir) return filePath;
    // 文件 → 取父目录
    return filePath.replace(/[/\\][^/\\]+$/, "");
  };

  const handleStartCreate = (type: "file" | "folder") => {
    setCreatingType(type);
    setCreatingName("");
    setTimeout(() => creatingInputRef.current?.focus(), 50);
  };

  const handleConfirmCreate = async () => {
    if (!creatingName.trim() || !creatingType) return;

    const targetDir = getTargetDir();
    const separator = targetDir.includes("\\") ? "\\" : "/";
    const fullPath = `${targetDir}${separator}${creatingName.trim()}`;

    let success = false;
    if (creatingType === "file") {
      success = await createFile(fullPath);
    } else {
      success = await createFolder(fullPath);
    }

    if (success) {
      toast.success(creatingType === "file" ? "文件已创建" : "文件夹已创建");
    } else {
      toast.error("创建失败，可能已存在");
    }
    setCreatingType(null);
    onClose();
  };

  const handleCancelCreate = () => {
    setCreatingType(null);
    onClose();
  };

  // 调整菜单位置，确保不超出屏幕
  const adjustedX = Math.min(x, window.innerWidth - 200);
  const adjustedY = Math.min(y, window.innerHeight - 200);

  if (creatingType) {
    return (
      <div
        ref={menuRef}
        className="fixed z-[9999] bg-bg-secondary border border-border rounded-lg shadow-xl p-2"
        style={{ left: adjustedX, top: adjustedY }}
      >
        <div className="text-[11px] text-text-tertiary mb-1 px-1">
          {creatingType === "file" ? "新建文件" : "新建文件夹"}
        </div>
        <div className="flex items-center gap-1">
          <input
            ref={creatingInputRef}
            type="text"
            value={creatingName}
            onChange={(e) => setCreatingName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleConfirmCreate();
              if (e.key === "Escape") handleCancelCreate();
            }}
            placeholder={creatingType === "file" ? "filename.ext" : "folder-name"}
            className="flex-1 bg-bg-primary border border-border rounded px-2 py-1 text-[12px] text-text-primary focus:outline-none focus:border-accent min-w-[140px]"
          />
          <button
            onClick={handleConfirmCreate}
            disabled={!creatingName.trim()}
            className="p-1 rounded hover:bg-accent/20 text-accent transition-colors disabled:opacity-50"
          >
            <Check size={12} />
          </button>
          <button
            onClick={handleCancelCreate}
            className="p-1 rounded hover:bg-bg-tertiary text-text-tertiary transition-colors"
          >
            <X size={12} />
          </button>
        </div>
      </div>
    );
  }

  if (isRenaming) {
    return (
      <div
        ref={menuRef}
        className="fixed z-[9999] bg-bg-secondary border border-border rounded-lg shadow-xl p-2"
        style={{ left: adjustedX, top: adjustedY }}
      >
        <div className="flex items-center gap-1">
          <input
            ref={inputRef}
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleConfirmRename();
              if (e.key === "Escape") handleCancelRename();
            }}
            className="flex-1 bg-bg-primary border border-border rounded px-2 py-1 text-[12px] text-text-primary focus:outline-none focus:border-accent"
          />
          <button
            onClick={handleConfirmRename}
            className="p-1 rounded hover:bg-accent/20 text-accent transition-colors"
          >
            <Check size={12} />
          </button>
          <button
            onClick={handleCancelRename}
            className="p-1 rounded hover:bg-bg-tertiary text-text-tertiary transition-colors"
          >
            <X size={12} />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={menuRef}
      className="fixed z-[9999] bg-bg-secondary border border-border rounded-lg shadow-xl py-1 min-w-[180px]"
      style={{ left: adjustedX, top: adjustedY }}
    >
      <MenuItem icon={<FilePlus size={13} />} label="新建文件" onClick={() => handleStartCreate("file")} />
      <MenuItem icon={<FolderPlus size={13} />} label="新建文件夹" onClick={() => handleStartCreate("folder")} />
      <div className="border-t border-border my-1" />
      <MenuItem icon={<Copy size={13} />} label="复制路径" onClick={handleCopyPath} />
      <MenuItem icon={<Clipboard size={13} />} label="复制相对路径" onClick={handleCopyRelativePath} />
      <MenuItem icon={<Copy size={13} />} label="复制文件名" onClick={handleCopyFileName} />
      <div className="border-t border-border my-1" />
      <MenuItem icon={<Pencil size={13} />} label="重命名" onClick={handleStartRename} />
      <MenuItem icon={<Trash2 size={13} />} label="删除" onClick={handleDelete} danger />
    </div>
  );
}

function MenuItem({ icon, label, onClick, danger }: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      className={`flex items-center gap-2 w-full px-3 py-1.5 text-[12px] hover:bg-accent/15 transition-colors ${
        danger ? "text-red-500 hover:text-red-600" : "text-text-primary hover:text-accent"
      }`}
      onClick={onClick}
    >
      <span className={danger ? "text-red-500" : "text-text-tertiary"}>{icon}</span>
      <span className="flex-1 text-left">{label}</span>
    </button>
  );
}
