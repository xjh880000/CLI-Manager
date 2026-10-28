import { useState, useEffect, useRef, type MouseEvent as ReactMouseEvent } from "react";
import { DndContext, closestCenter, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { TreeNode as TNode } from "../../lib/types";
import type { SessionStatus } from "../../stores/terminalStore";
import { useTreeActions } from "./TreeContext";
import { ProjectSessions } from "./ProjectSessions";
import { Folder, FolderPlus, Pencil, Trash2, Play, ChevronRight, Plus, AlertTriangle, Copy } from "../icons";

const STATUS_COLORS: Record<SessionStatus, string> = {
  running: "#9ece6a",
  exited: "#ff9e64",
  error: "#f7768e",
};

function InlineRename({ initial, onConfirm, onCancel }: { initial: string; onConfirm: (name: string) => void; onCancel: () => void }) {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);

  const submit = () => {
    const trimmed = value.trim();
    if (trimmed) onConfirm(trimmed);
    else onCancel();
  };

  return (
    <input
      ref={ref}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={submit}
      onKeyDown={(e) => {
        if (e.key === "Enter") submit();
        if (e.key === "Escape") onCancel();
      }}
      className="ui-tree-inline-input ui-focus-ring h-8 flex-1 px-2 text-xs text-on-surface outline-none"
      onClick={(e) => e.stopPropagation()}
    />
  );
}

function countDescendants(node: TNode): number {
  if (node.type === "project") return 1;
  let count = 0;
  for (const child of node.children) {
    count += child.type === "project" ? 1 : countDescendants(child);
  }
  return count;
}

interface TreeNodeItemProps {
  node: TNode;
  depth: number;
  density: "compact" | "comfortable";
  focusedNodeKey: string | null;
  onFocusNode: (key: string) => void;
}

export function TreeNodeItem({ node, depth, density, focusedNodeKey, onFocusNode }: TreeNodeItemProps) {
  const actions = useTreeActions();
  const itemId = node.type === "project" ? node.project.id : node.group.id;
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: itemId });
  const sortableStyle = { transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.5 : 1 };
  const compact = density === "compact";
  // 手机长按项目行 = 右键菜单（iOS 长按不会触发 contextmenu，不补这个就永远
  // 打不开项目菜单；Android 自带 contextmenu 时这里也不会重复触发）。
  const longPressRef = useRef<{ timer: number; x: number; y: number } | null>(null);
  const suppressClickRef = useRef(false);
  const clearLongPress = () => {
    if (longPressRef.current) {
      window.clearTimeout(longPressRef.current.timer);
      longPressRef.current = null;
    }
  };
  const indentBase = compact ? 4 : 6;
  const indentStep = compact ? 14 : 16;
  const paddingLeft = indentBase + depth * indentStep;
  // 会话行缩进：项目名起始位置（拖拽手柄 8 + 展开按钮 22 + 间隙）+ 额外缩进偏移，
  // 保证会话行永远在项目名右侧，形成清晰层级。
  const sessionIndent = paddingLeft + (compact ? 46 : 50);

  if (node.type === "project") {
    const p = node.project;
    const treeKey = `p:${p.id}`;
    const isSelected = actions.selectedId === p.id;
    const isMultiSelected = actions.selectedProjectIds.has(p.id);
    const status = actions.getProjectStatus(p.id);
    const pathInvalid = actions.isPathInvalid(p.id);
    // 近两天有会话的项目默认展开；近两天无会话的项目默认折叠（除非用户手动展开）。
    const isRecent = actions.recentProjectIds.has(p.id);
    const sessionsOpen = isRecent
      ? !actions.collapsedSessionProjectIds.has(p.id)
      : actions.expandedSessionProjectIds.has(p.id);
    const projectSessions = actions.projectSessions[p.id] ?? [];
    const sessionLoading = actions.sessionLoading[p.id] === true;

    return (
      <div
        ref={setNodeRef}
        style={{ ...sortableStyle }}
        {...attributes}
        role="treeitem"
        data-tree-key={treeKey}
        aria-level={depth + 1}
        aria-selected={isSelected || isMultiSelected}
        tabIndex={focusedNodeKey === treeKey ? 0 : -1}
        onFocus={() => onFocusNode(treeKey)}
      >
        <div
          className={`ui-tree-node ui-tree-project ui-focus-ring flex items-center rounded-xl cursor-pointer group/item ${
            compact ? "gap-1.5 py-1 text-[12px]" : "gap-2 py-1.5 text-[13px]"
          }`}
          data-selected={isSelected || isMultiSelected ? "true" : "false"}
          data-status={status ?? "idle"}
          data-invalid={pathInvalid ? "true" : "false"}
          style={{ paddingLeft, paddingRight: compact ? 8 : 10 }}
          onClick={(e) => {
            if (suppressClickRef.current) {
              suppressClickRef.current = false;
              e.preventDefault();
              e.stopPropagation();
              return;
            }
            actions.onSelectProject(e, p);
          }}
          onDoubleClick={() => actions.onOpenProject(p)}
          onContextMenu={(e) => actions.onContextMenuProject(e, p)}
          onTouchStart={(e) => {
            if (e.touches.length !== 1) return;
            const touch = e.touches[0];
            const x = touch.clientX;
            const y = touch.clientY;
            clearLongPress();
            longPressRef.current = {
              x,
              y,
              timer: window.setTimeout(() => {
                longPressRef.current = null;
                suppressClickRef.current = true;
                // 有些浏览器长按后不会再补发 click；到点强制复位，避免吞掉下一次正常点击
                window.setTimeout(() => {
                  suppressClickRef.current = false;
                }, 800);
                navigator.vibrate?.(10);
                actions.onContextMenuProject(
                  {
                    preventDefault() {},
                    stopPropagation() {},
                    clientX: x,
                    clientY: y,
                  } as unknown as ReactMouseEvent,
                  p
                );
              }, 500),
            };
          }}
          onTouchMove={(e) => {
            const lp = longPressRef.current;
            if (!lp) return;
            const touch = e.touches[0];
            if (!touch || Math.abs(touch.clientX - lp.x) > 10 || Math.abs(touch.clientY - lp.y) > 10) {
              clearLongPress();
            }
          }}
          onTouchEnd={clearLongPress}
          onTouchCancel={clearLongPress}
        >
          <span className="ui-tree-drag-handle shrink-0 opacity-0 group-hover/item:opacity-40 hover:!opacity-100 cursor-grab active:cursor-grabbing" {...listeners}>
            <svg width="8" height="14" viewBox="0 0 8 14" fill="currentColor"><circle cx="2" cy="2" r="1.2"/><circle cx="6" cy="2" r="1.2"/><circle cx="2" cy="7" r="1.2"/><circle cx="6" cy="7" r="1.2"/><circle cx="2" cy="12" r="1.2"/><circle cx="6" cy="12" r="1.2"/></svg>
          </span>
          <button
            onClick={(e) => { e.stopPropagation(); actions.onToggleProjectSessions(p.id); }}
            className="ui-tree-leading-icon ui-tree-expand-toggle relative inline-flex shrink-0 items-center justify-center rounded"
            title={sessionsOpen ? "收起近期对话" : "展开近期对话"}
            aria-label={sessionsOpen ? "收起近期对话" : "展开近期对话"}
            aria-expanded={sessionsOpen}
          >
            <ChevronRight
              size={12}
              strokeWidth={2}
              style={{ transition: "transform 150ms", transform: sessionsOpen ? "rotate(90deg)" : "rotate(0)" }}
            />
            {status && (
              <span
                className="ui-tree-status-dot absolute -right-0.5 -top-0.5 inline-block h-2 w-2 rounded-full"
                style={{ backgroundColor: STATUS_COLORS[status], color: STATUS_COLORS[status] }}
                role="status"
                aria-label={`Project ${status}`}
                title={status}
              />
            )}
          </button>
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
            <span className="block truncate font-medium">{p.name}</span>
            {p.cli_tool && (
              <span className="ui-tree-meta-chip inline-flex shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium leading-tight">
                {p.cli_tool}
              </span>
            )}
            {pathInvalid && (
              <span
                className="ui-tree-warning-chip inline-flex shrink-0 items-center justify-center rounded-full"
                title="路径不存在"
                aria-label="路径不存在"
              >
                <AlertTriangle size={12} strokeWidth={1.5} />
              </span>
            )}
          </span>
          <span className="ui-tree-item-actions hidden shrink-0 items-center gap-0.5 group-hover/item:flex group-focus-within/item:flex">
            <button onClick={(e) => { e.stopPropagation(); actions.onOpenProject(p); }} className="icon-btn" style={{ color: "var(--success)", opacity: 0.7 }} title="Open terminal">
              <Play size={14} strokeWidth={1.5} />
            </button>
            <button onClick={(e) => { e.stopPropagation(); actions.onCloneProject(p); }} className="icon-btn" style={{ color: "var(--text-muted)", opacity: 0.7 }} title="Clone">
              <Copy size={14} strokeWidth={1.5} />
            </button>
            <button onClick={(e) => { e.stopPropagation(); actions.onEditProject(p); }} className="icon-btn" style={{ color: "var(--text-muted)", opacity: 0.7 }} title="Edit">
              <Pencil size={14} strokeWidth={1.5} />
            </button>
            <button onClick={(e) => { e.stopPropagation(); actions.onDeleteProject(p); }} className="icon-btn" style={{ color: "var(--danger)", opacity: 0.7 }} title="Delete">
              <Trash2 size={14} strokeWidth={1.5} />
            </button>
          </span>
        </div>

        {projectSessions.length > 0 && (
          <div className="tree-collapse" data-open={sessionsOpen ? "true" : "false"}>
            <div className="tree-collapse-inner" role="group">
              <ProjectSessions
                sessions={projectSessions}
                source={actions.sessionSource}
                loading={sessionLoading}
                density={density}
                indent={sessionIndent}
                activeSessionIds={actions.activeSessionIds}
                renamingSessionKey={actions.renamingSessionKey}
                onContextMenuSession={(e, session) =>
                  actions.onContextMenuSession(e, p, session, "project")
                }
                onRenameConfirm={actions.onRenameSessionConfirm}
                onRenameCancel={actions.onRenameSessionCancel}
                onOpenSession={(session) => actions.onOpenSession(p, session)}
              />
            </div>
          </div>
        )}
      </div>
    );
  }

  const g = node.group;
  const treeKey = `g:${g.id}`;
  const isOpen = !actions.collapsedIds.has(g.id);
  const childCount = countDescendants(node);

  if (actions.renamingGroupId === g.id) {
    return (
      <div
        ref={setNodeRef}
        style={{ ...sortableStyle }}
        {...attributes}
        role="treeitem"
        data-tree-key={treeKey}
        aria-level={depth + 1}
        aria-expanded="true"
        aria-selected={false}
        tabIndex={focusedNodeKey === treeKey ? 0 : -1}
        onFocus={() => onFocusNode(treeKey)}
      >
        <div className={`flex items-center px-2 ${compact ? "gap-1 py-1" : "gap-1.5 py-1.5"}`}>
          <ChevronRight size={12} strokeWidth={2} style={{ transform: "rotate(90deg)" }} />
          <InlineRename initial={g.name} onConfirm={(name) => actions.onRenameConfirm(g.id, name)} onCancel={actions.onCancelRename} />
        </div>
      </div>
    );
  }

  return (
    <div
      ref={setNodeRef}
      style={{ ...sortableStyle }}
      {...attributes}
      role="treeitem"
      data-tree-key={treeKey}
      aria-level={depth + 1}
      aria-expanded={isOpen}
      aria-selected={false}
      tabIndex={focusedNodeKey === treeKey ? 0 : -1}
      onFocus={() => onFocusNode(treeKey)}
    >
      <div className={`ui-tree-group-shell ${compact ? "my-0.5" : "my-1"}`} style={{ marginLeft: depth === 0 ? 0 : 2 }}>
        <div
          className={`ui-tree-node ui-tree-group ui-focus-ring flex items-center rounded-xl font-semibold cursor-pointer group/grp ${
            compact ? "gap-1.5 py-1 text-[11px]" : "gap-2 py-1.5 text-[12px]"
          }`}
          data-selected="false"
          data-open={isOpen ? "true" : "false"}
          style={{ paddingLeft, paddingRight: compact ? 8 : 10, color: "var(--on-surface-variant)" }}
          onClick={() => actions.toggleCollapsed(g.id)}
          onContextMenu={(e) => actions.onContextMenuGroup(e, g.id, g.name)}
        >
          <span className="ui-tree-drag-handle shrink-0 opacity-0 group-hover/grp:opacity-40 hover:!opacity-100 cursor-grab active:cursor-grabbing" {...listeners}>
            <svg width="8" height="14" viewBox="0 0 8 14" fill="currentColor"><circle cx="2" cy="2" r="1.2"/><circle cx="6" cy="2" r="1.2"/><circle cx="2" cy="7" r="1.2"/><circle cx="6" cy="7" r="1.2"/><circle cx="2" cy="12" r="1.2"/><circle cx="6" cy="12" r="1.2"/></svg>
          </span>
          <span className="ui-tree-chevron inline-flex items-center justify-center">
            <ChevronRight size={12} strokeWidth={2} style={{ transition: "transform 150ms", transform: isOpen ? "rotate(90deg)" : "rotate(0)" }} />
          </span>
          <span className="ui-tree-leading-icon"><Folder size={16} strokeWidth={1.5} /></span>
          <span className="flex-1 text-left truncate">{g.name}</span>
          <span className="ui-tree-count-badge rounded-full px-1.5 text-[11px] font-medium">{childCount}</span>
          <span className="ui-tree-item-actions hidden shrink-0 items-center gap-0.5 group-hover/grp:flex group-focus-within/grp:flex">
            <button onClick={(e) => { e.stopPropagation(); actions.onStartGroup(g.id); }} className="icon-btn" style={{ color: "var(--success)", opacity: 0.7 }} title="启动本目录"><Play size={14} strokeWidth={1.5} /></button>
            <button onClick={(e) => { e.stopPropagation(); actions.onAddSubGroup(g.id); }} className="icon-btn" style={{ color: "var(--text-muted)", opacity: 0.7 }} title="Add sub-group"><FolderPlus size={14} strokeWidth={1.5} /></button>
            <button onClick={(e) => { e.stopPropagation(); actions.onAddProjectToGroup(g.id); }} className="icon-btn" style={{ color: "var(--success)", opacity: 0.7 }} title="Add project"><Plus size={12} strokeWidth={2} /></button>
            <button onClick={(e) => { e.stopPropagation(); actions.onRenameGroup(g.id, g.name); }} className="icon-btn" style={{ color: "var(--text-muted)", opacity: 0.7 }} title="Rename"><Pencil size={14} strokeWidth={1.5} /></button>
            <button onClick={(e) => { e.stopPropagation(); actions.onDeleteGroup(g.id, g.name); }} className="icon-btn" style={{ color: "var(--danger)", opacity: 0.7 }} title="Delete group"><Trash2 size={14} strokeWidth={1.5} /></button>
          </span>
        </div>

        {actions.newGroupParentId === g.id && (
          <div
            className={`flex items-center ${compact ? "gap-1.5 py-1" : "gap-2 py-1.5"}`}
            style={{ paddingLeft: paddingLeft + indentStep, paddingRight: compact ? 8 : 10 }}
          >
            <span className="ui-tree-leading-icon"><Folder size={16} strokeWidth={1.5} /></span>
            <InlineRename initial="" onConfirm={(name) => actions.onCreateGroup(g.id, name)} onCancel={actions.onCancelNewGroup} />
          </div>
        )}

        {node.children.length > 0 && (
          <div className="tree-collapse" data-open={isOpen ? "true" : "false"}>
            <div className="tree-collapse-inner" role="group">
              <DndContext sensors={[]} collisionDetection={closestCenter} onDragEnd={(event: DragEndEvent) => actions.onDragEnd(g.id, event)}>
                <SortableContext items={node.children.map((c) => c.type === "group" ? c.group.id : c.project.id)} strategy={verticalListSortingStrategy}>
                  <div className={`${compact ? "ml-2 space-y-0.5 pb-0.5" : "ml-2.5 space-y-0.5 pb-1"}`}>
                    {node.children.map((child) => (
                      <TreeNodeItem
                        key={child.type === "group" ? `g:${child.group.id}` : `p:${child.project.id}`}
                        node={child}
                        depth={depth + 1}
                        density={density}
                        focusedNodeKey={focusedNodeKey}
                        onFocusNode={onFocusNode}
                      />
                    ))}
                  </div>
                </SortableContext>
              </DndContext>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
