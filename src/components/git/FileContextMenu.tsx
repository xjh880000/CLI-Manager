import { useEffect, useRef, useState } from "react";
import { Copy, Clipboard, Trash2, Pencil, Check, X, FilePlus, FolderPlus, Scissors, ClipboardPaste, FolderOpen } from "lucide-react";
import { toast } from "sonner";
import { useFileTreeStore } from "../../stores/fileTreeStore";
import { openInExplorer } from "../../lib/externalTerminal";

interface FileContextMenuProps {
  x: number;
  y: number;
  filePath: string;
  projectPath: string | null;
  isDir?: boolean;
  isRootArea?: boolean;
  onClose: () => void;
}

export function FileContextMenu({ x, y, filePath, projectPath, isDir, isRootArea, onClose }: FileContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [creatingType, setCreatingType] = useState<"file" | "folder" | null>(null);
  const [creatingName, setCreatingName] = useState("");
  const creatingInputRef = useRef<HTMLInputElement>(null);
  const {
    deleteFile,
    createFile,
    createFolder,
    startRename,
    copyFile,
    cutFile,
    pasteFile,
    clipboard,
  } = useFileTreeStore();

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

  const handleOpenInExplorer = () => {
    // 如果是文件，打开文件所在的父目录；如果是文件夹，直接打开该文件夹
    const targetPath = isDir ? filePath : filePath.replace(/[/\\][^/\\]+$/, "");
    openInExplorer(targetPath);
    onClose();
  };

  const handleDelete = () => {
    const fileName = filePath.split(/[/\\]/).pop() || filePath;
    const toastId = toast(`删除 "${fileName}" ?`, {
      description: "此操作不可撤销",
      action: {
        label: "确认删除",
        onClick: async () => {
          const success = await deleteFile(filePath);
          if (success) {
            toast.success("已删除");
          } else {
            toast.error("删除失败");
          }
        },
      },
      duration: 8000,
    });
    onClose();

    // 监听 Enter 键确认删除
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Enter") {
        toast.dismiss(toastId);
        deleteFile(filePath).then((success) => {
          if (success) {
            toast.success("已删除");
          } else {
            toast.error("删除失败");
          }
        });
        window.removeEventListener("keydown", handleKeyDown);
      }
    };
    window.addEventListener("keydown", handleKeyDown);

    // 5秒后自动移除监听器
    setTimeout(() => {
      window.removeEventListener("keydown", handleKeyDown);
    }, 8000);
  };

  const handleStartRename = () => {
    startRename(filePath);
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

  const handleCopy = () => {
    copyFile(filePath);
    toast.success("已复制");
    onClose();
  };

  const handleCut = () => {
    cutFile(filePath);
    toast.success("已剪切");
    onClose();
  };

  const handlePaste = async () => {
    const targetDir = isDir ? filePath : filePath.replace(/[/\\][^/\\]+$/, "");
    const success = await pasteFile(targetDir);
    if (success) {
      toast.success("已粘贴");
    } else {
      toast.error("粘贴失败，目标可能已存在");
    }
    onClose();
  };

  return (
    <div
      ref={menuRef}
      className="fixed z-[9999] bg-bg-secondary border border-border rounded-lg shadow-xl py-1 min-w-[180px]"
      style={{ left: adjustedX, top: adjustedY }}
    >
      <MenuItem icon={<FilePlus size={13} />} label="新建文件" onClick={() => handleStartCreate("file")} />
      <MenuItem icon={<FolderPlus size={13} />} label="新建文件夹" onClick={() => handleStartCreate("folder")} />
      {!isRootArea && (
        <>
          <div className="border-t border-border my-1" />
          <MenuItem icon={<Copy size={13} />} label="复制" onClick={handleCopy} />
          <MenuItem icon={<Scissors size={13} />} label="剪切" onClick={handleCut} />
          {clipboard && (
            <MenuItem icon={<ClipboardPaste size={13} />} label="粘贴" onClick={handlePaste} />
          )}
          <div className="border-t border-border my-1" />
          <MenuItem icon={<Copy size={13} />} label="复制路径" onClick={handleCopyPath} />
          <MenuItem icon={<Clipboard size={13} />} label="复制相对路径" onClick={handleCopyRelativePath} />
          <MenuItem icon={<Copy size={13} />} label="复制文件名" onClick={handleCopyFileName} />
          <div className="border-t border-border my-1" />
          <MenuItem icon={<FolderOpen size={13} />} label="打开所在路径" onClick={handleOpenInExplorer} />
          <div className="border-t border-border my-1" />
          <MenuItem icon={<Pencil size={13} />} label="重命名 (F2)" onClick={handleStartRename} />
          <MenuItem icon={<Trash2 size={13} />} label="删除" onClick={handleDelete} danger />
        </>
      )}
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
