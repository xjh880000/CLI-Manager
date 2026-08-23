import { useState, useRef, useEffect } from "react";
import { ThemeToggle } from "../ThemeToggle";
import { BarChart3, Settings, Terminal, ListCollapse, ChevronDown, Folder, Code, Monitor } from "../icons";
import { SyncStatusIndicator } from "./SyncStatusIndicator";
import { Portal } from "../ui/Portal";
import type { ExternalTerminalMode } from "../../stores/settingsStore";

interface SidebarFooterProps {
  collapsed: boolean;
  externalTerminalMode: ExternalTerminalMode;
  compactModeEnabled: boolean;
  onExternalTerminalModeChange: (mode: ExternalTerminalMode) => void;
  onToggleExternalTerminal: (enabled: boolean) => void;
  onToggleCompactMode: () => void;
  onOpenStats?: () => void;
  onOpenSettings: () => void;
}

const TERMINAL_MODE_OPTIONS: { value: ExternalTerminalMode; label: string; icon: typeof Terminal }[] = [
  { value: "internal", label: "内置终端", icon: Terminal },
  { value: "external", label: "外部终端", icon: Monitor },
  { value: "vscode", label: "VS Code", icon: Code },
  { value: "explorer", label: "文件资源管理器", icon: Folder },
];

export function SidebarFooter({
  collapsed,
  externalTerminalMode,
  compactModeEnabled,
  onExternalTerminalModeChange,
  onToggleExternalTerminal,
  onToggleCompactMode,
  onOpenStats,
  onOpenSettings,
}: SidebarFooterProps) {
  const statsDisabled = !onOpenStats;
  const [showDropdown, setShowDropdown] = useState(false);
  const [dropdownPosition, setDropdownPosition] = useState({ x: 0, y: 0 });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!showDropdown) return;
    const handler = (e: MouseEvent) => {
      if (
        dropdownRef.current && !dropdownRef.current.contains(e.target as Node) &&
        triggerRef.current && !triggerRef.current.contains(e.target as Node)
      ) {
        setShowDropdown(false);
      }
    };
    const keyHandler = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowDropdown(false);
    };
    document.addEventListener("mousedown", handler);
    document.addEventListener("keydown", keyHandler);
    return () => {
      document.removeEventListener("mousedown", handler);
      document.removeEventListener("keydown", keyHandler);
    };
  }, [showDropdown]);

  const handleDropdownToggle = () => {
    if (!showDropdown && triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect();
      setDropdownPosition({ x: rect.left, y: rect.top - 10 });
    }
    setShowDropdown(!showDropdown);
  };

  const currentOption = TERMINAL_MODE_OPTIONS.find((o) => o.value === externalTerminalMode) ?? TERMINAL_MODE_OPTIONS[0];
  const CurrentIcon = currentOption.icon;

  if (collapsed) {
    return (
      <div className="px-2 py-2">
        <div className="flex flex-col items-center gap-1.5">
          <button
            onClick={onOpenStats}
            className="ui-focus-ring ui-icon-action"
            title="分析看板"
            aria-label="打开分析看板"
            disabled={statsDisabled}
          >
            <BarChart3 size={14} strokeWidth={1.5} />
          </button>
          <button
            onClick={onOpenSettings}
            className="ui-focus-ring ui-icon-action"
            title="设置"
            aria-label="打开设置"
          >
            <Settings size={14} strokeWidth={1.5} />
          </button>
          <button
            ref={triggerRef}
            onClick={handleDropdownToggle}
            className="ui-focus-ring ui-icon-action"
            data-active={externalTerminalMode !== "internal" ? "true" : "false"}
            title={`当前: ${currentOption.label}`}
            aria-label="切换启动方式"
            aria-haspopup="true"
            aria-expanded={showDropdown}
          >
            <CurrentIcon size={14} strokeWidth={1.5} />
          </button>
          {showDropdown && (
            <Portal>
              <div
                ref={dropdownRef}
                className="context-menu fixed z-[100]"
                style={{
                  left: dropdownPosition.x,
                  // bottom 锚定（视口底→按钮顶的距离）：不用 transform 定位，
                  // 否则 .context-menu 的 slide-down 入场动画会临时接管 transform、
                  // 压掉 translateY(-100%)，动画结束后菜单才跳到正确位置（先下后上闪跳）
                  bottom: window.innerHeight - dropdownPosition.y,
                  minWidth: 160,
                }}
                role="menu"
              >
                {TERMINAL_MODE_OPTIONS.map((option) => {
                  const Icon = option.icon;
                  return (
                    <button
                      key={option.value}
                      className="context-menu-item flex w-full items-center gap-2 text-left text-[12px]"
                      role="menuitem"
                      onClick={() => {
                        onExternalTerminalModeChange(option.value);
                        setShowDropdown(false);
                      }}
                    >
                      <Icon size={14} strokeWidth={1.5} />
                      <span className="flex-1">{option.label}</span>
                      {externalTerminalMode === option.value && <span className="text-primary">✓</span>}
                    </button>
                  );
                })}
              </div>
            </Portal>
          )}
          <button
            onClick={() => onToggleExternalTerminal(externalTerminalMode === "internal")}
            className="ui-focus-ring ui-icon-action"
            data-active={externalTerminalMode !== "internal" ? "true" : "false"}
            title={externalTerminalMode !== "internal" ? "已启用外部终端" : "已禁用外部终端"}
            aria-label={externalTerminalMode !== "internal" ? "关闭外部终端" : "开启外部终端"}
            aria-pressed={externalTerminalMode !== "internal"}
          >
            {/* Monitor（系统窗口）：与下拉里"外部终端"选项图标一致，且不再和精简模式的旧终端图标混淆 */}
            <Monitor size={14} strokeWidth={1.5} />
          </button>
          <button
            onClick={onToggleCompactMode}
            className="ui-focus-ring ui-icon-action"
            data-active={compactModeEnabled ? "true" : "false"}
            title={compactModeEnabled ? "已启用精简模式" : "已禁用精简模式"}
            aria-label={compactModeEnabled ? "关闭精简模式" : "开启精简模式"}
            aria-pressed={compactModeEnabled}
          >
            {/* ListCollapse（收起列表）：语义=精简/紧凑，替代与外部终端几乎一样的 TerminalSquare */}
            <ListCollapse size={14} strokeWidth={1.5} />
          </button>
          <SyncStatusIndicator collapsed onOpenSettings={onOpenSettings} />
        </div>
      </div>
    );
  }

  return (
    <div className={collapsed ? "px-2 py-2" : "px-2.5 py-2.5"}>
      <div className="flex items-center justify-between gap-2">
        <ThemeToggle />
        <div className="flex items-center gap-1.5">
          <button
            onClick={onOpenStats}
            className="ui-focus-ring ui-icon-action"
            title="分析看板"
            aria-label="打开分析看板"
            disabled={statsDisabled}
          >
            <BarChart3 size={14} strokeWidth={1.5} />
          </button>
          <button
            onClick={onOpenSettings}
            className="ui-focus-ring ui-icon-action"
            title="设置"
            aria-label="打开设置"
          >
            <Settings size={14} strokeWidth={1.5} />
          </button>
        </div>
      </div>
      <div className="ui-sidebar-footer-card mt-3">
        <button
          ref={triggerRef}
          className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left"
          onClick={handleDropdownToggle}
          aria-haspopup="true"
          aria-expanded={showDropdown}
        >
          <div className="flex items-center gap-2">
            <CurrentIcon size={14} strokeWidth={1.5} className="text-on-surface-variant" />
            <div>
              <div className="text-[10px] text-on-surface-variant">打开方式</div>
              <div className="text-xs font-semibold text-on-surface">{currentOption.label}</div>
            </div>
          </div>
          <ChevronDown size={12} strokeWidth={2} className={`text-on-surface-variant transition-transform ${showDropdown ? "rotate-180" : ""}`} />
        </button>
        {showDropdown && (
          <Portal>
            <div
              ref={dropdownRef}
              className="context-menu fixed z-[100]"
              style={{
                left: dropdownPosition.x,
                // bottom 锚定：同上，避免 slide-down 动画压制 transform 造成位置闪跳
                bottom: window.innerHeight - dropdownPosition.y,
                minWidth: 180,
              }}
              role="menu"
            >
              {TERMINAL_MODE_OPTIONS.map((option) => {
                const Icon = option.icon;
                return (
                  <button
                    key={option.value}
                    className="context-menu-item flex w-full items-center gap-2 text-left text-[12px]"
                    role="menuitem"
                    onClick={() => {
                      onExternalTerminalModeChange(option.value);
                      setShowDropdown(false);
                    }}
                  >
                    <Icon size={14} strokeWidth={1.5} />
                    <span className="flex-1">{option.label}</span>
                    {externalTerminalMode === option.value && <span className="text-primary">✓</span>}
                  </button>
                );
              })}
            </div>
          </Portal>
        )}
      </div>
      <div className="ui-sidebar-footer-card mt-2 flex items-center justify-between gap-3 px-3 py-2.5">
        <div className="text-xs font-semibold text-on-surface">外部终端</div>
        <button
          className="switch ui-focus-ring"
          data-on={externalTerminalMode !== "internal" ? "true" : "false"}
          onClick={() => {
            if (externalTerminalMode === "internal") {
              onExternalTerminalModeChange("external");
            } else {
              onExternalTerminalModeChange("internal");
            }
          }}
          title={externalTerminalMode !== "internal" ? "已启用外部终端" : "已禁用外部终端"}
          aria-label={externalTerminalMode !== "internal" ? "关闭外部终端" : "开启外部终端"}
          aria-pressed={externalTerminalMode !== "internal"}
        >
          <span className="switch-thumb" />
        </button>
      </div>
      <div className="ui-sidebar-footer-card mt-2 flex items-start justify-between gap-3 px-3 py-2.5">
        <div>
          <div className="flex items-center gap-2">
            <div className="text-xs font-semibold text-on-surface">精简模式</div>
            <span className="ui-primary-gradient rounded-full px-2 py-0.5 text-[10px] font-semibold tracking-[0.08em]">
              NEW
            </span>
          </div>
        </div>
        <button
          className="switch ui-focus-ring mt-0.5"
          data-on={compactModeEnabled ? "true" : "false"}
          onClick={onToggleCompactMode}
          title="隐藏右侧内嵌终端，仅保留左侧启动器"
          aria-label={compactModeEnabled ? "关闭精简模式" : "开启精简模式"}
          aria-pressed={compactModeEnabled}
        >
          <span className="switch-thumb" />
        </button>
      </div>
      <div className="mt-2">
        <SyncStatusIndicator onOpenSettings={onOpenSettings} />
      </div>
    </div>
  );
}
