/**
 * 项目路径 ↔ 历史会话的匹配工具。
 *
 * 历史会话有两种可用于关联到项目的信息：
 *  - project_key：
 *      · Claude：`~/.claude/projects/<project_key>/` 目录名，是项目路径的编码形式
 *        （`\`→`-`、`:`→`-`、空格→`-`、全小写，如 `E:\E-Code\CLI-Manager` → `e--e-code-cli-manager`）
 *      · Codex：会话文件相对 `~/.codex/sessions` 的父目录路径（`\`→`/`，按日期组织，无法匹配项目路径）
 *  - cwd：会话记录的工作目录（真实路径）。Codex 的 session_meta 里存了 cwd，
 *    Claude 部分会话也有。用 cwd 可与项目 path 做路径归一化匹配。
 *
 * 匹配优先级：先用 project_key 候选匹配，再用 cwd 路径匹配。
 */

/** 路径归一化：统一斜杠、去末尾斜杠、转小写，用于路径比较。 */
export function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

/** 两个路径是否指向同一目录（归一化后比较）。 */
export function pathsEqual(a: string, b: string): boolean {
  if (!a || !b) return false;
  return normalizePath(a) === normalizePath(b);
}

/**
 * 把项目路径编码成 Claude Code 的 project_key 形式。
 * Claude 规则：路径中**每一个非字母数字字符**（`:`、`\`、`/`、空格、`_`、`.`、中文等）
 * 都单独替换为 `-`（不合并连续 `-`），再转小写。
 * 例如 `E:\E-Code\CLI-Manager` → `e--e-code-cli-manager`
 *      `C:\Users\xjh-new\_test_empty` → `c--users-xjh-new--test-empty`
 *      `F:\code\E-Code\工具：逆向反代\opencode2api` → `f--code-e-code---------opencode2api`
 *
 * 2026-10-28 修正：旧规则只替换 `\ / :` 和空白，中文/下划线/点原样保留，
 * 导致含中文路径的项目（如 opencode2api、中转：讯飞pdf问题处理）永远匹配不到
 * 自己的 Claude 会话目录，只能靠会话里的 cwd 兜底。
 */
export function toClaudeProjectKey(path: string): string {
  return path.replace(/[^A-Za-z0-9]/g, "-").toLowerCase();
}

/**
 * 生成一个项目路径的所有候选 project_key（用于与历史会话匹配）。
 * 返回的 key 均已小写归一化，调用方匹配时也需对历史 key 小写化。
 */
export function candidateProjectKeys(path: string): string[] {
  const candidates = new Set<string>();

  candidates.add(toClaudeProjectKey(path).toLowerCase());

  // 去掉盘符前缀的形态（如 `E:/E-Code/CLI-Manager` → `E-Code/CLI-Manager`）
  const noDrive = path.replace(/^[A-Za-z]:/, "");
  candidates.add(toClaudeProjectKey(noDrive).toLowerCase());

  // 末尾去斜杠
  const trimmed = path.replace(/[\\/]+$/, "");
  candidates.add(toClaudeProjectKey(trimmed).toLowerCase());

  return [...candidates].filter((k) => k.length > 0);
}

/**
 * 判断一个历史会话是否属于某个项目路径。
 * 同时用 project_key（Claude 编码）和 cwd（真实路径）匹配。
 * @param projectKey 历史会话的 project_key（原样，内部会小写归一化）
 * @param cwd 历史会话的工作目录（可能为空）
 * @param projectPath 项目配置的 path
 */
export function sessionBelongsToProject(
  projectKey: string,
  cwd: string | null | undefined,
  projectPath: string
): boolean {
  if (!projectPath) return false;

  // 1) project_key 候选匹配（Claude 编码）
  if (projectKey) {
    const normalized = projectKey.trim().toLowerCase();
    if (normalized) {
      const candidates = candidateProjectKeys(projectPath);
      if (candidates.includes(normalized)) return true;
    }
  }

  // 2) cwd 路径匹配（Codex 等）
  if (cwd && cwd.trim()) {
    if (pathsEqual(cwd, projectPath)) return true;
  }

  return false;
}
