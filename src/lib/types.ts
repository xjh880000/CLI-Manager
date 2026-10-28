export interface Group {
  id: string;
  name: string;
  parent_id: string | null;
  sort_order: number;
  created_at: string;
}

export interface Project {
  id: string;
  name: string;
  path: string;
  group_name: string;
  group_id: string | null;
  sort_order: number;
  cli_tool: string;
  startup_cmd: string;
  env_vars: string;
  shell: string;
  created_at: string;
  updated_at: string;
}

export interface CreateProjectInput {
  name: string;
  path: string;
  group_id?: string | null;
  group_name?: string;
  cli_tool?: string;
  startup_cmd?: string;
  env_vars?: string;
  shell?: string;
}

export interface UpdateProjectInput {
  name?: string;
  path?: string;
  group_id?: string | null;
  group_name?: string;
  sort_order?: number;
  cli_tool?: string;
  startup_cmd?: string;
  env_vars?: string;
  shell?: string;
}

export interface CreateGroupInput {
  name: string;
  parent_id?: string | null;
}

export type TreeNode =
  | { type: "group"; group: Group; children: TreeNode[] }
  | { type: "project"; project: Project };

export interface TerminalSession {
  id: string;
  projectId?: string;
  title: string;
  // 重建 PTY 必需参数
  cwd?: string;
  shell?: string | null;
  envVars?: Record<string, string>;
  startupCmd?: string;
  /**
   * 终端尺寸归谁管："desktop" | "web"（= 创建它的那端）。
   * ⚠️ 一个 PTY 进程只有一个宽度。非 owner 端只能"照抄"当前列数，
   * 不能按自己屏幕改宽度 —— 否则对方画面立刻叠字错乱且永不自愈。
   */
  owner?: string;
  // 跨端发现的临时会话（exe/web 互相注入的孤儿）：标记后不参与持久化，
  // 防止 saveSessions 把它们写入 localStorage、刷新后 restoreSessions 又重建复活。
  discovered?: boolean;
}

export interface PersistedSplit {
  primarySessionIndex: number;
  direction: "horizontal" | "vertical";
  secondSessionCwd?: string;
  secondSessionShell?: string | null;
  ratio: number;
}

export interface CommandTemplate {
  id: string;
  project_id: string | null;
  session_id?: string | null;
  name: string;
  command: string;
  description: string;
  sort_order: number;
}

export interface CreateTemplateInput {
  project_id?: string | null;
  session_id?: string | null;
  name: string;
  command: string;
  description?: string;
}

export interface UpdateTemplateInput {
  name?: string;
  command?: string;
  description?: string;
  sort_order?: number;
}

export interface CommandHistoryEntry {
  id: string;
  project_id: string | null;
  command: string;
  executed_at: string;
}

export type HistorySource = "claude" | "codex";
export type HistorySourceFilter = "all" | HistorySource;

export interface HistorySessionSummary {
  session_id: string;
  source: HistorySource;
  project_key: string;
  title: string;
  file_path: string;
  created_at: number;
  updated_at: number;
  message_count: number;
  branch?: string | null;
  cwd?: string | null;
}

export interface HistoryMessage {
  role: string;
  content: string;
  timestamp?: string | null;
}

export interface HistorySessionDetail extends HistorySessionSummary {
  messages: HistoryMessage[];
}

export interface HistorySearchHit {
  session_id: string;
  source: HistorySource;
  project_key: string;
  title: string;
  file_path: string;
  role: string;
  snippet: string;
  timestamp?: string | null;
}

export type PromptScope = "global" | "project" | "session";

export interface HistoryPromptItem {
  session_id: string;
  source: HistorySource;
  project_key: string;
  file_path: string;
  session_title: string;
  updated_at: number;
  message_index: number;
  prompt: string;
  timestamp?: string | null;
}

export interface SessionMeta {
  session_key: string;
  session_id: string;
  source: HistorySource;
  project_key: string;
  file_path: string;
  alias: string;
  starred: number;
  tags_json: string;
  updated_at: string;
}

export interface HistorySessionView extends HistorySessionSummary {
  sessionKey: string;
  alias: string;
  starred: boolean;
  tags: string[];
  displayTitle: string;
}

export interface HistoryStatsProjectItem {
  project_key: string;
  sessions: number;
  messages: number;
  input_tokens: number;
  output_tokens: number;
}

export interface HistoryStatsModelItem {
  model: string;
  sessions: number;
  ratio: number;
}

export interface HistoryStatsHeatmapDay {
  day_start_utc: number;
  sessions: number;
  messages: number;
  level: number;
  session_refs: HistorySessionSummary[];
}

export interface HistoryStatsDailySeriesItem {
  day_start_utc: number;
  sessions: number;
  messages: number;
  input_tokens: number;
  output_tokens: number;
}

export interface HistoryStatsSourceItem {
  source: string;
  sessions: number;
  messages: number;
  input_tokens: number;
  output_tokens: number;
}

export interface HistoryStatsProjectEfficiencyItem {
  project_key: string;
  sessions: number;
  messages: number;
  input_tokens: number;
  output_tokens: number;
  avg_messages_per_session: number;
}

export interface HistoryStatsHourlyActivityItem {
  hour: number;
  sessions: number;
  messages: number;
}

export interface HistoryStatsPayload {
  range_days: number;
  total_sessions: number;
  total_messages: number;
  total_input_tokens: number;
  total_output_tokens: number;
  project_ranking: HistoryStatsProjectItem[];
  model_distribution: HistoryStatsModelItem[];
  heatmap: HistoryStatsHeatmapDay[];
  daily_series: HistoryStatsDailySeriesItem[];
  source_distribution: HistoryStatsSourceItem[];
  project_efficiency: HistoryStatsProjectEfficiencyItem[];
  hourly_activity: HistoryStatsHourlyActivityItem[];
}

export const SHELL_OPTIONS = [
  { value: "powershell", label: "PowerShell" },
  { value: "cmd", label: "CMD" },
  { value: "pwsh", label: "PowerShell Core" },
  { value: "wsl", label: "WSL" },
  { value: "bash", label: "Bash" },
] as const;

export type GitFileStatus = "added" | "modified" | "deleted" | "renamed" | "untracked" | "copied";

export interface GitFileChange {
  path: string;
  status: GitFileStatus;
  additions: number;
  deletions: number;
}

export interface GitStatusPayload {
  branch: string | null;
  files: GitFileChange[];
  is_git_repo: boolean;
}

export interface GitDiffPayload {
  file_path: string;
  diff: string;
}

export interface GitFileLogEntry {
  hash: string;
  subject: string;
  author_date: string;
  author_name: string;
}

export interface GitFileLogPayload {
  file_path: string;
  entries: GitFileLogEntry[];
}

export interface SqliteColumnInfo {
  name: string;
  col_type: string;
}

export interface SqliteTableInfo {
  name: string;
  columns: SqliteColumnInfo[];
  rows: any[][];
  row_count: number;
}

export interface SqliteDbPayload {
  file_path: string;
  tables: SqliteTableInfo[];
  error: string | null;
}

export interface FileTreeNode {
  name: string;
  isDir: boolean;
  children?: FileTreeNode[];
  filePath?: string;
  status?: GitFileStatus;
  additions?: number;
  deletions?: number;
}
