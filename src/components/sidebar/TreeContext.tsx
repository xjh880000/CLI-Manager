import { createContext, useContext, type MouseEvent as ReactMouseEvent } from "react";
import type { DragEndEvent } from "@dnd-kit/core";
import type { HistorySource, HistorySessionView, Project } from "../../lib/types";
import type { SessionStatus } from "../../stores/terminalStore";

export interface TreeActions {
  selectedId: string | null;
  selectedProjectIds: Set<string>;
  newGroupParentId: string | null;
  collapsedIds: Set<string>;
  renamingGroupId: string | null;
  onSelectProject: (e: ReactMouseEvent, p: Project) => void;
  onSelectProjectByKeyboard: (p: Project) => void;
  onOpenProject: (p: Project) => void;
  onEditProject: (p: Project) => void;
  onCloneProject: (p: Project) => void;
  onDeleteProject: (p: Project) => void;
  onAddSubGroup: (parentId: string) => void;
  onAddProjectToGroup: (groupId: string) => void;
  onStartGroup: (groupId: string) => void;
  onRenameGroup: (id: string, name: string) => void;
  onRenameConfirm: (id: string, newName: string) => void;
  onCancelRename: () => void;
  onDeleteGroup: (id: string, name: string) => void;
  onContextMenuProject: (e: ReactMouseEvent, p: Project) => void;
  onContextMenuGroup: (e: ReactMouseEvent, groupId: string, groupName: string) => void;
  onCreateGroup: (parentId: string | null, name: string) => void;
  onCancelNewGroup: () => void;
  toggleCollapsed: (id: string) => void;
  getProjectStatus: (projectId: string) => SessionStatus | null;
  isPathInvalid: (projectId: string) => boolean;
  onDragEnd: (parentId: string | null, event: DragEndEvent) => void;

  // —— 项目近期对话 ——
  /** 当前数据源（默认 claude，可切 all/codex）。 */
  sessionSource: "all" | HistorySource;
  /** 每个项目的会话列表（已按更新时间倒序）。 */
  projectSessions: Record<string, HistorySessionView[]>;
  /** 每个项目的会话加载状态。 */
  sessionLoading: Record<string, boolean>;
  /** 近两天内有会话的项目 id 集合（用于「默认展开」判断）。 */
  recentProjectIds: Set<string>;
  /** 近两天有会话、但用户手动折叠的项目 id 集合。 */
  collapsedSessionProjectIds: Set<string>;
  /** 近两天无会话、但用户手动展开的项目 id 集合。 */
  expandedSessionProjectIds: Set<string>;
  /** 切换某项目近期对话的展开/折叠。 */
  onToggleProjectSessions: (projectId: string) => void;
  /** 打开某条会话：在项目目录打开对应 CLI 终端并自动 resume 到该会话历史。 */
  onOpenSession: (project: Project, session: HistorySessionView) => void;
  /** 当前终端正打开的历史会话 session_id 集合（用于行高亮与状态点）。 */
  activeSessionIds: Set<string>;
  /** 右键某条会话：置顶 / 重命名 / 在历史中打开。 */
  onContextMenuSession: (
    e: ReactMouseEvent,
    project: Project,
    session: HistorySessionView,
    surface: "recent" | "project"
  ) => void;
  /** 正在行内重命名的会话 key。 */
  renamingSessionKey: string | null;
  onRenameSessionConfirm: (session: HistorySessionView, name: string) => void;
  onRenameSessionCancel: () => void;
  /** 切换数据源。 */
  onChangeSessionSource: (source: "all" | HistorySource) => void;
}

export const TreeContext = createContext<TreeActions | null>(null);

export function useTreeActions(): TreeActions {
  const ctx = useContext(TreeContext);
  if (!ctx) throw new Error("useTreeActions must be used within TreeContext.Provider");
  return ctx;
}
