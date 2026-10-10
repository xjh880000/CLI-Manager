> 全局真身：C:\Users\xjh-new\.claude\memory\2026-10-11_ClaudeCode打字乱跳与全屏渲染模式.md
> 本文件是快照副本，要改内容请改全局真身。

---
name: claude-code-typing-jump-fullscreen-renderer
description: Claude Code 生成内容时打字输入框乱跳/左右跳怎么办——根因是行内渲染模式，官方解药=全屏渲染模式（/tui fullscreen、CLAUDE_CODE_NO_FLICKER、fullscreen renderer）；含 claude 2.1.296 daemon 后台任务机制（parkedJob、--fork-session、spare/slash worker）、备用屏 ESC[?1049h 判定全屏/行内的诊断手法、抓 pty 输出做指纹、以及「测试 /tui 命令会污染用户 settings.json」的教训。用户问"打字的时候乱跳""输入框乱跳""输入框跳舞""全屏模式""tui 怎么切"时读这篇。
metadata:
  type: pattern
---

# 2026-10-11 Claude Code「生成时打字乱跳」根因与全屏渲染模式

## 背景 / 场景

**触发场景**：用户说"AI 生成内容的时候打字，输入框区域乱跳（左右或位置跳），AI 不生成时打字正常"。在 CLI-Manager（或任何终端壳）里跑 claude 都可能报这个。

## 结论（根因已定论）

**这是 Claude Code 自身的「行内渲染模式」问题，不是终端壳（CLI-Manager）的 bug。**

- **行内模式（inline）**：对话像聊天记录往下滚，输入框被"顶"在最后一行跟着滚 → AI 流式输出时输入框被推着走 = 乱跳。这是 Claude Code GitHub 上挂了 1 年多的头号 issue，影响所有终端（VSCode / SSH / Windows Terminal）。
- **全屏模式（fullscreen renderer）**：用终端"备用屏幕"（alternate screen，`ESC[?1049h`），输入框钉死在屏幕底部，整屏刷新——输入框不再动。官方修复。

## 解法（官方命令）

| 命令 / 变量 | 作用 |
|---|---|
| `/tui fullscreen` | 切全屏；写入 `~/.claude/settings.json` 的 `"tui": "fullscreen"`（持久） |
| `/tui default` | 切回行内（写 `"tui": "default"`） |
| `CLAUDE_CODE_NO_FLICKER=1` | 环境变量版，启动时生效，**不改偏好** |

命令回显语义（实测原文）："Saved. **Background sessions always use the fullscreen renderer while attached**; the fullscreen renderer **will apply to sessions started directly with `claude`**."
= ① 后台会话（被 attach 时）**总是**全屏 ② 偏好保存后，**下次直接启动**的会话生效（对当前已运行的直接启动会话不立即生效）。

## 实测事实（2026-10-11，claude 2.1.296 / Windows / 新机 xjh-new）

- **这台机器官方灰度已放量**：不带任何 tui 设置启动 = 自动全屏（抓 pty 输出见到 1049h，启动 1.7 秒时发出）
- `settings.json` 里 `"tui": "default"`（显式值）= 行内（会乱跳）；**无键 = 走官方默认（当前=全屏）**
- 全屏副作用：鼠标被 claude 接管（翻页 `PgUp`/`PgDn`、搜历史 `Ctrl+O`、`CLAUDE_CODE_DISABLE_MOUSE=1` 可关）；终端原生滚动条不再滚 claude 内容（退出 claude 后恢复）

## claude 2.1.296 daemon / 后台任务架构（本次新发现）

- 用户消息可能被主会话 **park 给后台 worker** 执行：主进程 `sessions/<pid>.json` 里出现 `"parkedJobId": "<jobid>"`
- worker 进程命令行：`claude.exe --session-id <新id> --fork-session --resume <原transcript.jsonl> --reply-on-resume --disallowed-tools PowerShell --permission-mode acceptEdits`，外面套一层 `--bg-pty-host \\.\pipe\cc-daemon-<hash>-pty-<jobid> 131 47`
- daemon 进程：`claude daemon run --origin transient --spawned-by "{...}"`；worker 两类 `spare`（备胎）/ `slash`（任务）
- 🔴 Windows 上 daemon 给 bg worker 强制 `CLAUDE_CODE_ALT_SCREEN_FULL_REPAINT=1` + `CLAUDE_CODE_SESSION_KIND=bg`（二进制证据 `O()==="windows"&&{CLAUDE_CODE_ALT_SCREEN_FULL_REPAINT:"1"},...e.env,CLAUDE_CODE_SESSION_KIND:"bg"`）——**这是 bg worker 自己的，不能用来推断前台会话模式**
- 相关文件：
  - `~/.claude/sessions/<pid>.json` —— pid↔sessionId + status + `parkedJobId` + name
  - `~/.claude/daemon/roster.json` —— worker 花名册（pid / sessionId / **decModes** / dispatch）
  - `~/.claude/daemon/pty-pids/<jobid>.pid`、`attach-journal/*.json`（attach 记录：msgsLoaded 等）
  - `~/.claude/history.jsonl` —— **用户输入历史（含斜杠命令）**！查"用户跑过什么命令"用这个
  - `~/.claude/jobs/<jobid>/`

## 诊断手法（判一个 claude 会话是全屏还是行内）

1. **硬特征**：启动序列里的 `ESC[?1049h`（进备用屏）+ 鼠标追踪 DECSET（`1000h/1002h/1003h/1006h`）。**行内模式没有这些**（只有 1004/2004/2031）
2. ⚠️ **PTY 回放缓冲 ~512KB 会把启动序列冲掉** → 抓到的量 > 512KB = 缓冲满 = 启动序列已丢（1049h 必然找不到，**别据此下"行内"结论**）；**找"缓冲没满"的会话**（如只抓到 140KB 的）看开头才有启动序列
3. 辅助指纹（**不可单独定罪**）：换行密度（行内 ~9/KB、全屏纯重绘 ~1/KB）、底部行定位占比——两种模式都是增量重绘，光看指纹区分不了，必须回到第 1 条
4. 抓 pty 输出（CLI-Manager 环境）：`GET /api/terminal/sessions`（Cookie `cli_manager_password=<密码>` 认证）→ WS `ws://127.0.0.1:17999/ws/pty/<id>?password=<密码>` **只读订阅**（历史=JSON `{"type":"output","data":base64}`，实时=纯 base64 文本；只有发 `{"type":"write","data":...}` 才写入 → 只读探测安全）
5. 进程对应：`Get-CimInstance Win32_Process -Filter "Name='claude.exe'"` 看命令行（`--resume` / `--fork-session` / `--bg-pty-host` 区分主进程 / worker）

## 🔴 教训：在用户机器上测试 `/tui` 会污染用户偏好

测试时跑了 `/tui default`（想验证切换效果），**把用户的 settings.json 从"无键(全屏)"改成了 `"tui": "default"`** → 用户重启 claude 后变回行内模式，**还以为是没修好**。

- **测 /tui 前先备份 settings.json**，测完恢复（备份 → Python UTF-8 写 → `json.load` 校验）
- 恢复法：改 `"tui"` 键值（无键=官方默认；fullscreen=锁定全屏）
- 重启 claude 会重新读 settings → 偏好改动**下次启动才生效**（对已运行会话无效）

## 反例 / 不要这样

- ❌ 别在终端壳（CLI-Manager / Windows Terminal 等）代码里找"乱跳"根因——模式选择在 claude 内部，终端壳只照实显示字节流
- ❌ 别只看"换行密度/定位密度"下结论（两种模式都是增量重绘，指纹相似；必须找 1049h / 鼠标模式这类硬特征）
- ❌ 别把 `CLAUDE_CODE_ALT_SCREEN_FULL_REPAINT=1`（bg worker 环境变量）当成"前台会话也全屏"的证据
- ❌ 别用"`/tui fullscreen` 后界面没变化"判断没生效——**bg attached 会话本来就总是全屏**，命令回显已说明

## 适用范围

- claude 2.1.296 / Windows 实测；全屏模式本身是官方功能（`/tui`、`NO_FLICKER` 均在 claude.exe 二进制中确认）
- "行内模式打字乱跳"的机制对所有终端通用；本文第 4 节 pty 探测手法是 CLI-Manager 专属（其他终端壳同理可抓自己的输出流）
- 不适用：非 claude 的其他 CLI 工具（症状相似但机制不同）
