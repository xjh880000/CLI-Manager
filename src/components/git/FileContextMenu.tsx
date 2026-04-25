import { useEffect, useRef } from "react";
import { Copy, Clipboard } from "lucide-react";
import { toast } from "sonner";

interface FileContextMenuProps {
  x: number;
  y: number;
  filePath: string;
  projectPath: string | null;
  onClose: () => void;
}

export function FileContextMenu({ x, y, filePath, projectPath, onClose }: FileContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);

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

  // 调整菜单位置，确保不超出屏幕
  const adjustedX = Math.min(x, window.innerWidth - 200);
  const adjustedY = Math.min(y, window.innerHeight - 150);

  return (
    <div
      ref={menuRef}
      className="fixed z-[9999] bg-bg-secondary border border-border rounded-lg shadow-xl py-1 min-w-[180px]"
      style={{ left: adjustedX, top: adjustedY }}
    >
      <MenuItem icon={<Copy size={13} />} label="复制路径" onClick={handleCopyPath} />
      <MenuItem icon={<Clipboard size={13} />} label="复制相对路径" onClick={handleCopyRelativePath} />
      <MenuItem icon={<Copy size={13} />} label="复制文件名" onClick={handleCopyFileName} />
    </div>
  );
}

function MenuItem({ icon, label, shortcut, onClick }: {
  icon: React.ReactNode;
  label: string;
  shortcut?: string;
  onClick: () => void;
}) {
  return (
    <button
      className="flex items-center gap-2 w-full px-3 py-1.5 text-[12px] text-text-primary hover:bg-accent/15 hover:text-accent transition-colors"
      onClick={onClick}
    >
      <span className="text-text-tertiary">{icon}</span>
      <span className="flex-1 text-left">{label}</span>
      {shortcut && (
        <span className="text-[10px] text-text-tertiary">{shortcut}</span>
      )}
    </button>
  );
}
