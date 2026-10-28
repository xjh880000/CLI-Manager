# Changelog
## [Unreleased]

### 修复：网页端访问会把桌面终端搞乱 / 点对话会打断桌面那股（跨端共享重做）

- **根因**：一个 PTY 进程只有一个宽度。手机打开网页后，网页端也按自己的屏幕算列数（约 38 列）并写回 PTY → 桌面端正在跑的 Claude Code 立刻按 38 列重画，可桌面画面仍按 120 列渲染 → 满屏叠字，而且桌面容器尺寸没变、ResizeObserver 不触发 → **永不自愈**，只能杀进程重开
- **第二个根因**：网页端侧边栏点一条「桌面端正在聊的」会话时，本地匹配不到已开终端（跨端注入的会话没有启动命令），于是又开了一个 `claude --resume <id>` —— **两个进程抢同一份 transcript**，看起来就是「点了就把桌面打断了」
- **修法一（尺寸控制权）**：PTY 记录 `owner`（谁创建的）。**只有创建者能改宽度**，另一端一律"照抄"：后端 `resize_by()` 非 owner 直接 409；桌面端 `pty_resize` 同样走这道闸。接管要显式点按钮（新增 `/api/terminal/take-over` + `pty_take_over`），接管后广播 `owner-changed`，两端立刻换角色
- **修法二（记住终端开了哪条会话）**：创建终端时把 `startup_cmd`（`claude --resume <id>`）一并交给后端存进会话元数据；另一端据此把「终端」和「会话」对上，点侧边栏直接切过去，**不再重复开 PTY**
- **修法三（DSH 式记录文件视图，手机默认用）**：新增 `LiveConversation`（对话视图）。它读 Claude Code / Codex 自己写的 `.jsonl` 转录，**按本机屏幕重排**，2 秒轮询；输入仍写进同一个 PTY（写输入不改宽度），所以两端能同时说话、实时同步。转录不是逐字落盘的，另有一行「实时输出」（剥掉 ANSI 的末行）证明它在干活
  - 默认策略：**窄屏 + 终端由另一端创建 + 能认出会话 id** 时用对话视图；右下角一键切「终端 / 对话」
- **修法四（尺寸广播）**：新增 `Resized` 事件，owner 改列数时广播，所有端照抄，杜绝"一端折行一端不折行"
- **顺手修**：`sessionSizes` 记录后端真实尺寸；非 owner 端 xterm 按真实列数渲染，屏幕窄时横向滚动（不缩放字体，避免小到看不清）
- 涉及：`src-tauri/src/pty/manager.rs`、`src-tauri/src/commands/terminal.rs`、`src-tauri/src/lib.rs`、`src-tauri/src/web/server.rs`、`src/lib/api.ts`、`src/lib/types.ts`、`src/stores/terminalStore.ts`、`src/components/XTermTerminal.tsx`、`src/components/SplitTerminalView.tsx`、`src/components/LiveConversation.tsx`（新）、`src/App.css`

### 新增：一键更新本机安装版（scripts\update-local.bat）

- **问题**：`E:\CLI-Manager\cli-manager.exe` 是 10-11 的旧包，源码改了但主程序里没有 —— 每次改完都得手动 build + 手动拷 exe + 手动拷 dist，容易漏，还容易只拷一半（前端和后端版本对不上）
- **新增脚本**：双击 `scripts\update-local.bat` 即可。流程 = 检查应用是否已退出（**不会强杀任何进程**，在跑就提示你先从托盘退出）→ 备份 `cli-manager.exe.bak-<时间戳>` 和 `dist.bak-<时间戳>` → 用最新 release 产物替换 exe + dist → 校验 → 用 WMI 启动（父进程脱离终端，关终端不会带走应用）
- **本次已手工执行同样流程**：`E:\CLI-Manager\cli-manager.exe` 已换成 10-28 06:21 的新构建（24,204,800 bytes），`E:\CLI-Manager\dist` 已换成新前端（旧版备份为 `dist.bak-20261028-061522`）。**当前仍在跑的是旧进程，需要从托盘退出再启动才会用上新后端**（前端 dist 已即时生效，手机网页版现在就是新版）
- **登录页也修了 iOS 缩放**：Web 登录页的密码框原来 14px —— iOS 聚焦会自动整页放大，输入密码时页面被顶飞；窄屏下改成 16px（桌面视觉不变）
- 涉及：`scripts/update-local.ps1`（新）、`scripts/update-local.bat`（新）、`src-tauri/src/web/server.rs`

### 优化：手机网页版交互（锁屏自愈 / 长按菜单 / 粘贴 / 触摸拖拽）

- **锁屏回来终端「假死」**：PTY 输出 WS 断线后原来只重试 10 次（约 35 秒）就永久放弃 → 手机锁屏一分钟回来，输出不再刷新、打字也没有回显，只能整页刷新。现在只要还有订阅者就无限重连（退避 8 秒封顶），并在 `online` / 页面重新可见时**立即唤醒**；只有服务端明确回 `ERROR:session-not-found`（会话真没了）才停止
- **重连不再整屏重复**：服务端每次 WS 连接都会先回放最近 64KB 输出，而客户端 xterm 里已经有这些内容 → 重连一次就整屏重复/乱码。改为**首次连接（含页面刷新）带 `replay=1` 取历史快照，重连 `replay=0` 不回放**（`web/server.rs` 新增 query 参数）
- **手机长按 = 右键**：会话行、项目行长按 500ms 弹出同一套菜单（打开 / 置顶 / 重命名 / 历史 / 复制；项目菜单同理）。iOS 长按不触发 `contextmenu`，不补这个就永远打不开菜单；手指移动 >10px 视为滚动取消，触发后拦掉浏览器补发的 click
- **终端加「粘贴」键**：手机从别处复制命令后一键贴进 PTY（换行统一转 CR）；浏览器没给剪贴板权限时提示改用系统键盘粘贴
- **底部面板可手指拖高**：拖拽条触摸热区加到 16px；手机上面板高度上限 45%，软键盘弹出时自动给主终端让位
- **触摸目标**：手机侧栏会话行 ≥34px、项目行 ≥38px；项目行「打开终端」按钮常显（手机没有 hover），其余操作走长按菜单
- 涉及：`src/lib/api.ts`、`src-tauri/src/web/server.rs`、`src/components/sidebar/{SessionRow,TreeNodeItem}.tsx`、`src/components/MobileTerminalKeys.tsx`、`src/App.tsx`、`src/web/mobile.css`、`src/App.css`

### 优化：手机网页版终端输入体验（快捷键条 + 键盘遮挡 + 输入缩放）

- **新增手机端快捷键条**：终端标签栏下方一排按键（Esc / Tab / ↑↓←→ / 回车 / Ctrl+C / Ctrl+D）。软键盘没有这些键，Claude Code 这类 TUI 的菜单、中断、补全在手机上原本没法操作；按键直接写入 PTY，与键盘输入同一条路径，且按下时不会收起软键盘
- **软键盘不再盖住终端**：手机键盘是浮层，`100vh` 不会跟着缩小 → 用 `visualViewport.height` 写 CSS 变量，窄屏下应用高度跟着键盘收缩，终端自动重新 fit，输入时始终能看到光标行
- **iOS 聚焦不再整页放大**：Safari 聚焦字号 <16px 的输入框会自动缩放页面；xterm 隐藏输入框固定 16px（元素本身不可见，不影响终端渲染），iOS 上其余输入控件也统一 16px
- 涉及：`src/components/MobileTerminalKeys.tsx`（新）、`src/components/TerminalTabs.tsx`、`src/App.tsx`、`src/web/mobile.css`

### 新增：侧边栏「最近 + 工作区」双视图（对齐 DSH 侧边栏）

- **布局**：搜索框下方新增视图切换条（双视图 / 仅最近 / 仅工作区 + 手动刷新）；双视图时上半部分为跨项目「最近」列表（默认 8 条，可展开），下半部分保留原「工作区」项目树；视图选择写入 `settings.json`，重启后保持
- **置顶会话**：复用现有 `session_meta.starred`，在最近区顶部独立折叠块展示（折叠状态存 localStorage），置顶项同时保留在最近列表里并用图钉区分（与 DSH 默认行为一致）
- **统一会话行**：新增 `SessionRow`，最近 / 置顶 / 项目近期对话三处共用；显示来源徽标（数据源 all 时）、状态点（终端已打开）、图钉、标题、项目标签、相对时间；终端正打开的历史会话会高亮（按 `startupCmd` 里的 resume id 匹配）
- **会话右键菜单**：打开终端 / 置顶·取消置顶 / 重命名（行内输入，写 `session_meta.alias`）/ 在历史中打开 / 复制会话 ID
- **搜索联动**：侧边栏搜索框同时过滤项目树和最近会话（标题 / 项目名），占位文案改为「搜索项目 / 会话…」
- **兜底**：最近列表里项目已删除或路径对不上的会话，直接用会话自带的 `cwd` 打开终端，不再点了没反应
- **防重复开终端**：点一条已经有终端在跑的历史会话，直接切到那个终端，不再连点几次开出一排重复会话
- **修复隐患**：历史工作区切换来源筛选会连带把共享的会话列表也过滤掉，导致侧边栏「最近」变空（直到重启）。现在 store 始终加载全量来源，历史工作区在本地按来源过滤，两边互不影响
- **未做（P2）**：未读 / 待回标记需要后端新增字段，本次未动数据库；当前状态点只表示「终端已打开」
- 涉及：`src/components/sidebar/{index,RecentSessions,SessionRow,ProjectSessions,TreeNodeItem,TreeContext,SidebarSearch}.tsx`、`src/stores/{settingsStore,historyStore}.ts`、`src/components/HistoryWorkspace.tsx`、`src/App.css`、`src/components/icons.ts`
- 设计稿：`docs/mockups/sidebar-dsh-style.html` / `.png`

### 修复：侧边栏「近期对话」冻结在启动那一刻——新会话看不到（含中文路径项目永远匹配不到会话）

- **现象**：应用常驻一段时间后，侧边栏每个项目下面的「近期对话」不再更新；刚聊完的会话看不到，`opencode2api` / `中转：讯飞pdf问题处理` 这类项目展开后完全没有对话
- **根因①（列表不刷新）**：会话列表只在侧边栏挂载时加载一次（`sessionLoadTriggered`），之后只有打开历史工作区才会重载。实测本机数据库缓存最后一次扫描停在 10-25，而 10-27/10-28 新增的十几个会话全部不可见
- **根因②（中文路径匹配失败）**：`toClaudeProjectKey` 只替换 `\ / :` 和空白；Claude Code 实际规则是**每个非字母数字字符都替换为 `-`**（中文、`_`、`.` 同样替换，且不合并连续 `-`）。含中文路径的项目 project_key 永远对不上，只能靠会话里的 cwd 兜底
- **修复**：
  - `historyStore` 新增 `refreshSessions()`：后台静默刷新（不闪 loading、不打断当前选中会话、列表无变化不触发重渲染、并发去重）
  - 侧边栏触发时机：**20 秒轮询** + 窗口重新可见/聚焦立即刷新 + 侧边栏从折叠态展开立即刷新 + 点击项目箭头展开/收起对话时立即刷新
  - `toClaudeProjectKey` 改为 `path.replace(/[^A-Za-z0-9]/g, "-")`，与 Claude Code 实际编码一致（已用本机 4 个项目目录逐个验证：CLI-Manager / xjh-new / opencode2api / 中转pdf 全部命中）
  - 会话行相对时间每 60 秒走一格（「刚刚」不再永久停在挂载时刻）
  - 后端过滤 `subagents/` 下的子代理转录：它们不是可 resume 的会话，列在近期对话里点开必然失败，还会按更新时间挤掉真实会话
- 涉及：`src/stores/historyStore.ts`、`src/components/sidebar/index.tsx`、`src/components/sidebar/ProjectSessions.tsx`、`src/lib/projectKeyMatch.ts`、`src-tauri/src/commands/history.rs`

### 修复：AI 生成内容时打字，输入法组合文字/候选窗满屏乱跳（真凶：xterm.js 组合浮层「跟随光标」）

- **现象**：claude 等 TUI 流式生成时用中文打字，组合文字（拼音串）和候选窗被拽着在终端里满屏跳；**cmd 里跑 claude 无此问题**（原生控制台输入法不走这段逻辑）
- **根因**：xterm.js 6.0.0 `CompositionHelper.updateCompositionElements()` 挂在 onRender 上——组合期间**每一帧重绘**都把组合浮层与隐藏 textarea（Windows 候选窗定位锚点）重新定位到「当前光标格」；AI 生成时光标满屏跑（实测 8 秒 2833 次定位），组合文字就被拖着跳
- **修复**（新增 `src/lib/imeCompositionFix.ts`，双端接入）：①**生成中**（判据：最近 1 秒光标移动 >30 次，实测生成 ~350 次/秒 vs 打字 ≤10 次/秒）→ 组合文字/候选窗锚定「稳定格」= 生成前输入框位置，不再被乱跳的光标拽着跑；**空闲打字**（含连续快速打字）→ 锚定当前光标，**与原生行为逐字节一致**（零退化）②一次组合（start→end）**只定位一次并锁存**，打字过程中绝对不动
- **安全性**：仅当 xterm 内部结构符合预期时生效，任何异常静默放弃，不影响终端基本功能（升级 xterm 后若内部结构变化，补丁自动失效而不是搞坏终端）
- **验证**：无头 Chrome 双终端对照实验（真实生成流回放）——生成中：无补丁端组合期间跟随光标跑动（3 个位置），打补丁端全程钉死在稳定格（1 个位置）；空闲连续打字：打补丁端与原生端锚点逐字节一致（861.802px == 861.802px）✅
- 涉及：`src/lib/imeCompositionFix.ts`（新）、`XTermTerminal.tsx`、`web/WebApp.tsx`

### 新增：新终端默认目录可配置（「+ 新建」不再固定落在用户主目录）

- **问题**：「+ 新建」/ Ctrl+T / 命令面板创建的通用终端不传 cwd，固定落在系统默认目录（用户主目录，如 `C:\Users\xjh88`），设置里无任何入口可改
- **新增**：设置 → 通用 → 终端与侧栏 → **「新终端默认目录」**（输入框 + 「浏览…」系统目录选择器 + 失焦校验路径存在性提示）
- **行为**：留空 = 保持原行为（系统默认目录）；目录不存在时**自动回退到系统默认目录并提示一次**（不会因路径失效导致新建失败）
- **覆盖入口**：主标签栏「+ 新建」、标签右键菜单、Ctrl+T、Ctrl+Shift+N 无项目兜底、命令面板"新建终端"、底部面板新建按钮
- 涉及：`settingsStore.ts`（新字段 `defaultNewTerminalCwd`）、`terminalStore.ts`（`createDefaultSession` / `createDefaultPanelSession` + 路径解析/回退）、`GeneralSettingsPage.tsx`、`TerminalTabs.tsx`、`useKeyboardShortcuts.ts`、`CommandPalette.tsx`、`BottomTerminalPanel.tsx`

### 新增：Git 面板开关按钮（手机端此前无法重新打开）

- **问题**：GitPanel 此前无条件常驻渲染，手机端成为覆盖浮层，一旦关掉/被盖住就没有任何重新打开的入口
- **新增**：工具行"会话历史"旁新增 **Git 开关按钮**（GitBranch 图标），点击切换 Git 面板显隐
- 显隐状态 localStorage 记忆；首次按视口初始化（桌面默认开、手机默认关）
- 桌面端行为不变

### 修复：历史会话窄条渲染真凶——后台标签页被兜底推成 10x5 垃圾尺寸

- **实证**：用户 F12 日志 `force-resize pushed {cols:10,rows:5}`（多个后台会话）
- **根因**：display:none 的后台 tab 容器宽高为 0，fit 算出 10x5；1.2s 兜底缺"容器可见性"
  检查，且 `cw>200` 条件在 cw=0 时恰好放行 → **每次刷新页面把所有后台 PTY 尺寸改坏**
- **修复**：t3 推送前强制要求容器可见（cw≥200 / ch≥80）；onResize 最小值收紧 20x4
- **自愈**：已被改坏的会话，刷新后活跃 tab 正常 fit 即恢复；切到后台 tab 时同样自愈

### 修复：跨设备打开旧会话永远窄条渲染（PTY 尺寸同步失效）

- **现象**：手机上用过的会话在电脑宽屏打开，Claude Code 永远按窄宽度渲染；输入触发重绘也不恢复
- **实证**：后端日志无任何 `pty resize` 记录 → 前端 onResize 事件链静默失效，PTY 停留在出生时的记忆尺寸
- **兜底**：终端挂载 1.2s 后主动读 fit 结果并**强制推送一次** PTY 尺寸（幂等），不再依赖事件链；异常窄值仍被合理性校验拦截

### 修复：回放与实时流内容叠影（刷新后终端内容重复错乱）

- **现象**：回放功能上线后，刷新页面终端内容出现"同一段话出现两遍、顺序错乱"的叠影
- **根因**：WS 处理先订阅实时流、再抓历史快照——两步之间到达的输出既进快照又进实时队列，重连时被写两遍
- **修复**：调换为先快照后订阅；毫秒级缺失由 TUI 全屏重绘自愈
- 实测：重连回放正常且无重复 ✅

### 修复：手机版设置中心 UI 挤压变形 —— 单栏化 + 响应式网格

- **现象**：手机打开设置页很丑——左侧 220px 竖导航 + 右侧内容双栏硬塞进 417px 屏，内容区被挤成不到 200px 窄条
- **修复**：
  - 设置中心窄屏(≤768px)单栏化：左侧竖导航变**顶部横向滚动 tab 条**，内容区全宽
  - GeneralSettingsPage 三处写死列数（`grid-cols-3`/`grid-cols-2`）改响应式断点列数（手机 1 列、宽屏恢复多列）
  - mobile.css 断点统一为 768px（与项目现有移动端适配一致）
- 涉及：`SettingsLayout.tsx`、`SettingsNav.tsx`、`GeneralSettingsPage.tsx`、`mobile.css`

### 修复：web 端刷新/重连后终端空白"卡半中央"—— 新增输出回放缓冲（ttyd 同款方案）

- **现象**：手机 web 每次刷新页面，终端一片空白像加载到一半；新建终端也长时间只见空框不见提示符
- **根因**：PTY 输出是"实时流"，没有记忆——刷新后前端是新屏幕，WS 重连前 PowerShell 已输出的提示符/内容永远补不回来；frp 链路 WS 建立慢时空白期更长
- **修复**：后端为每个 PTY 维护**输出回放缓冲区**（最近 512KB，超出裁掉最旧）：
  - 读线程持续把输出写入缓冲；WS 连接建立时先把缓冲整段发给客户端（与实时流同格式），再进入实时转发
  - 订阅先于快照，回放与实时流无缝衔接、无重叠无丢失
  - 前端零改动（收到的第一条 output 消息就是历史）；会话退出时缓冲一并清理
- **实测**：连接 → 断开 → 重连，重连后立即收到含提示符的完整回放 ✅
- 涉及：`src-tauri/src/pty/manager.rs`（histories 缓冲 + get_history）、`src-tauri/src/web/server.rs`（handle_pty_ws 先回放）
- 附带：新增 `test-replay.mjs` / `test-latency.mjs` 诊断脚本（项目根目录，可随时删除）

### 修复：桌面端新建终端光标跳到第二行 + 清理 Console 噪音日志 + PTY 出生带正确尺寸

- **现象**：桌面端新建终端，PowerShell 提示符画出来了，但光标落在第二行
- **根因**：PTY 创建固定 80x24 → PowerShell 按 80 列画出提示符 → 前端 fit 后 resize 到实际尺寸 → ConPTY/PSReadLine 收到 resize 重绘当前行，光标掉到第二行
- **修复**：PTY 一出生就带正确尺寸——
  - `pty_create` / web `/api/terminal/create` 支持可选 `cols`/`rows`
  - 前端记住上次终端尺寸（localStorage `cli-manager:last-term-size`），新建时直接传入；两端终端首次 fit 成功后保存尺寸
  - 第二次起创建即正确尺寸 → 无事后 resize → 无重绘 → 光标稳在提示符后（第一次使用无记忆时仍可能一次 resize，属预期）
- **日志清理**（Console 刷屏治理，诊断能力保留）：
  - 删除循环内高频日志：`[persist] discoverSession/skip: dup/tombstone/restore skip` 系列（82 会话时刷几十屏）、gitStore 的 `syncProject/loadStatus` 调试 log、XTermTerminal 的 fit retry 过程日志
  - 精简保留低频动作日志：createSession/closeSession（去大数组）、initSessionSync full pull（只打数量）
  - 保留异常路径日志：`[ws]` 断线重连、`[echo] suspended`、resize 极端值拦截 —— 出问题时 F12 仍能定位
- 涉及：`manager.rs`、`commands/terminal.rs`、`web/server.rs`、`api.ts`、`terminalStore.ts`、`XTermTerminal.tsx`、`WebApp.tsx`、`gitStore.ts`

### 优化：web 端打字"即时手感"——local echo 放宽到多字符（中文 IME 上屏不再等 PTY 回显）+ web server 开 gzip（刷新快 3 倍）

- **现象**：cli.xyuai.me（手机→VPS→frp→本地 17999）打字 0.1~0.5s 延迟；页面刷新慢
- **根因 1（打字卡）**：上一轮 local echo 只对"单个 Unicode 字符"本地回显——中文 IME 上屏是**整串一次性到达**（如"你好"），被排除在本地回显外 → 等 PTY 回显 = 完整网络往返延迟
- **修复 1**：放宽为"无控制字符 + ≤32 字符"全部本地乐观回显并记入 echoBuf 前缀去重（bash 对输入原样回显，中文词组也能消费干净、无双显示）；大段粘贴（>32 字符）仍不本地 echo 防错位；Tab 等控制字符仍不进 echoBuf。仅 web 端 `src/web/WebApp.tsx`
- **根因 2（刷新慢）**：前端 bundle 1.26MB **未开 gzip**，走海外 VPS + frp 链路每刷新全量下载
- **修复 2**：axum 挂 `tower-http::compression::CompressionLayer`（gzip）——JS 1.26MB → ~360KB（实测 HTML 响应 Content-Encoding: gzip ✓）；assets 已有 `max-age=31536000, immutable` 缓存头（登录后生效），刷新不再重复下载
- 涉及：`src-tauri/Cargo.toml`（+compression-gzip）、`src-tauri/src/web/server.rs`（CompressionLayer）、`src/web/WebApp.tsx`
- **说明**：local echo 保证"按下立即显示"（本地渲染）；PTY 实际收到字符执行仍有物理 RTT（frp 链路无法消除）

### 修复：终端"每词一行"仍复现 —— 根因是 w/18 校验太松，cellWidth 未就绪的"中间错误值"（如 14 列）漏网写入 PTY（桌面 XTermTerminal + web WebTerminal 同步）

- **现象**：web/桌面切到 Claude Code 会话，`docker / compose / logs / --tail / 50 zhihu` 每词一行，statusline 截断成 `|| ma` —— PTY cols 被写成 ~14
- **根因**：上一轮 safeFit 三重防御的**合理性校验阈值 `w/18` 太松**。cellWidth 未就绪时 fit 算出"容器宽但 cols 偏小"的中间错误值（250px 容器算 14 列），而 250px 的阈值是 `floor(250/18)=13` → **14 > 13 校验放行**，且 fit() 内部触发的 onResize 用同一套松校验 → 中间错误值写入 PTY
- **修复**：
  1. **cellWidth 就绪门控（核心）**：canvas 首帧渲染（onRender）前，safeFit 只重试不 fit、onResize 一律拦截不写 PTY（`cellReadyRef` / `renderedOnce`）。cellWidth 未就绪时**根本不产生 resize 写入**，从源头杜绝中间错误值进 PTY
  2. **阈值收紧双保险**：`w/18` → `w/12`（每字符 ~12px 估容量，真实 8.4px 留 30% 余量；cellWidth 就绪时正常 fit 不会被误拦，未就绪的 14 列对 250px 容器 → 14 < 20 拦截）
  3. 挂载时序变为：`term.open` → 首帧渲染（onRender）→ `cellReady=true` → 首次正确 fit（此时 cellWidth 可信，一次算对）；display:none 挂载的 tab 不渲染 → 不写 PTY（保持创建时默认 80 列，不会每词一行）→ 切 tab 可见后首帧渲染再 fit
- **已有损坏会话**：刷新页面/切换 tab 后，fit 会把正确 cols 写回 PTY，statusline 立即恢复；已 wrap 的旧文本不会重排（终端特性），关闭重开该会话即可完全恢复
- 双端同步：`src/components/XTermTerminal.tsx` + `src/web/WebApp.tsx`

### 修复：web 端 local echo 中文输入双重显示（手机远程打字"你"→"你你"）

- **根因**：乐观回显只把**单字节 ASCII** 记入 echoBuf 参与去重；中文/多字节字符（IME 上屏、粘贴）本地显示后不进 echoBuf，PTY 回显时无法前缀消费 → 双重显示
- **修复**：改为"**单个 Unicode 码点 + 无控制字符**"才本地 echo 并进 echoBuf（中文单字也去重）；多字符（IME 词组上屏/粘贴）不本地 echo 直接等 PTY 回显；Tab 等控制字符不进 echoBuf（bash 回显补全结果整行重写，残留 `\t` 无法消费会误触发 2s 超时暂停）；退格按 `Array.from` 码点弹出（emoji 代理对不再被切半个）
- 仅 web 端：`src/web/WebApp.tsx`

### 修复：终端再次"每词一行"——safeFit 三重防御（桌面 XTermTerminal + web WebTerminal 同步）

- **现象**：切到 Claude Code 会话 tab，文字堆成一列（statusline 被截断成 "|| ma / max..."），说明 PTY/xterm 前端 cols 又被设成极小值
- **根因**：上次修复的 safeFit 有 3 个漏洞：
  1. **重试计数共享**：`display:none` 的非活跃 tab 挂载时"容器不可见"重试把计数耗到上限，切 tab 变可见后首次 fit（cellWidth 未就绪）算错 cols，可用的"不合理 cols 重试"额度只剩 2-3 次，还没等 cellWidth 就绪就放弃重试
  2. **fit() 改坏前端不回滚**：`fit()` 在 cellWidth 未就绪时直接把 xterm 前端 cols 改成小值，即使拦截不写 PTY，**前端也按窄列 wrap 已有输出** → 每词一行；且容器尺寸不再变化时 ResizeObserver 不触发，永远不恢复（"打开 F12 才恢复"的真相）
  3. **`w>200` 才校验**：容器窄（<200px）或瞬时窄时小 cols 直接放行
- **修复**：
  - 容器不可见 / cols 不合理**两套独立重试计数**（10 次 / 12 次）
  - fit 算出不合理 cols 时**立即把前端 cols 回滚到 lastGoodDims**，杜绝前端按窄列 wrap
  - 容器过窄（w<200 或 h<80）**跳过 fit 保留当前 cols**，等 ResizeObserver 在尺寸稳定后再 fit
  - **`onRender` 一次性 fit**：canvas 首帧渲染后 cellWidth 就绪，是 fit 正确的可靠信号（display:none 时 canvas 不渲染，切 tab 变可见后首次渲染触发）
- 双端同步修改：`src/components/XTermTerminal.tsx` + `src/web/WebApp.tsx`

### 优化：web 端打字"本地手感"（local echo 乐观回显 + 超时暂停检测，根治远程延迟体感）

- **现象**：手机经 cli.xyuai.me 打字，虽然输入已走 WS（少一次往返），但仍等 PTY 回显才显示——每个字符 1 个完整网络往返（RTT 500ms+），感觉"不像本地打字"
- **根因**：xterm 真实终端必须把字符发给 PTY 等它回显，物理 RTT（VPS 在海外）无法消除；dsh 觉得快是因为它是个普通输入框（字符浏览器本地渲染，回车才发送，本地触发的是"即时"的——而真实终端无"本地渲染，回车发送"的机制，每个字符都要 PTY 确认）
- **修复（WebTerminal local echo 三重机制）**：
  - **乐观回显**：`onData` 可打印字符**立即本地 `term.write` 显示**，不等 PTY 回显；同时维护 `echoBuf` 记录已本地显示的字符，用于后续去重
  - **智能去重**：`onPtyOutput` 收到回显时，按前缀消费与 `echoBuf` 匹配的字符（bash 默认逐字符回显，每个字符正好对上），只写剩余内容，避免双重显示
  - **超时暂停**：本地 echo 的字符若 2s 内未被 PTY 回显消费（密码输入 `stty -echo`、Claude Code/vim TUI 自绘不回显），自动暂停本地 echo，避免密码明文泄漏和字符闪现；用户按回车提交命令时恢复
  - 退格/回车/控制序列不本地 echo，退格只清 echoBuf（bash 会回显退格序列，本地也删会双删乱屏）
- **限制**：桌面端本地 PTY 回显已够快，不启用 local echo；WebTerminal 只在 web 浏览器端渲染


### 优化：web 端打字延迟（手机远程访问）——输入走 WebSocket，不再每次击键 HTTP POST

- **现象**：手机浏览器经 cli.xyuai.me（HTTPS → VPS → frp 穿透 → 本地 17999）打字，回显延迟 >100ms
- **根因**：web 端 `terminalWrite` 每次击键发一次 `HTTP POST /api/terminal/write`——每次都是 手机→VPS→本地 的完整往返 + 可能的 TLS 握手（≈2×RTT + 握手开销）
- **修复（复用已建立的输出 WS 做双向）**：
  - 后端 `handle_pty_ws` 用 `tokio::select!` 同时监听输出流 + 客户端消息；收到 `{"type":"write","data":"..."}` 直接 `pty.write`
  - 前端 `terminalWrite`：web 模式下若该 session 的 WS 连接已 OPEN，通过 WS 单向推送（≈1×RTT，无握手），否则回退 HTTP POST（首次击键 WS 未建立时兜底）
- **效果**：打字延迟从「2×RTT + TLS 握手」降到「1×RTT」，frp 穿透链路的协议开销减半
- **说明**：物理网络 RTT（手机→VPS→本地）无法消除，若链路本身 RTT 接近 100ms，实际体感仍可能略超；此优化已做到软件层极限
- 桌面 exe 端不受影响（本就走 invoke 直连）

### 修复：终端每词一行（桌面+web）真正根因 = cellWidth 未就绪算出"中间错误列数"，F12 才触发重算

- **现象**：终端（尤其点击侧边栏会话打开 Claude Code / Codex）命令、对话内容逐字/逐词换行（每行 2~7 个字符）挤成一团；**打开 F12 控制台后恢复正常**
- **"打开 F12 就恢复"是关键线索**：F12 改变窗口内 WebView 尺寸 → ResizeObserver 触发重新 fit → 才把正确 cols 写进 PTY。说明 PTY 的 cols 从一开始就是错的，且之后容器尺寸不变、ResizeObserver 不触发 → 一直错着
- **真正根因**：xterm 的 `cellWidth`（字符宽）在 canvas 首次渲染前未就绪，FitAddon 的 `fit()` 会算出**"容器明明很宽、cols 却偏小"的中间错误值**（约 15~40 列，不是极端 2 列）——它不小到触发旧逻辑 `<10` 的重试/过滤，于是直接被写入 PTY → 终端按十几列排版 → 每词一行
- **修复（动态合理性校验，桌面 XTermTerminal + web WebTerminal 双端同源）**：
  - 原固定阈值 `<10` 改为动态阈值：容器宽 >200px 时，若算出 `cols < 容器宽/18`（不足应容纳列数的一半）视为 cellWidth 未就绪 → **不写入 PTY** + 延迟 200ms 重试（最多 8 次），直到 cellWidth 就绪算出正确列数
  - `onResize` 发送前同样做动态校验，异常值直接拦截
  - 挂载后延迟补 fit（RAF + 250ms + 800ms），保证 cellWidth 就绪后最终 fit 一次，不再依赖"碰巧容器尺寸变化"
- **效果**：新开的终端（桌面 exe + 浏览器 web）不再每词一行，也不需要开 F12 才恢复；旧会话（PTY 已是小列数）关闭重开即可
- **说明**：上一轮只修了 web 端 WebTerminal 缺 safeFit 的极端 cols=2 路径，未覆盖"cellWidth 中间错误值"这条更隐蔽的主因——本次双端一起补齐

### 修复 + 诊断：web 端会话持久化两问题（删除刷新又出现 / 新建刷新消失）

- **全量诊断日志**：关键路径加 `[persist]` 前缀 logWarn——`initSessionSync` 拉到的后端全量列表 + 墓碑、`discoverSession` 注入/跳过原因（id 去重 / cwd 去重 / 墓碑）、`restoreSessions` localStorage 内容 + activeCwdSet + 每 session 处置决策、`closeSession`/`createSession` 持久化状态。打开浏览器 F12 → Console 就能看到
- **墓碑扩展 cwd**：之前只记录 id，但"删除后刷新又出现"可能是**同 cwd 的另一个 PTY**（底部面板旧会话 / 历史重复）被注入主栏——id 墓碑挡不住；改为记录 {id, cwd}，`discoverSession` 注入时同时检查 cwd 墓碑
- **墓碑 TTL 30→60 秒**：给更多时间让后端 PTY 真正被杀掉，减少过期后复活窗口
- **问题一：删除会话后立即刷新，又"复活"了**——`closeSession` 先移除 UI + 写 localStorage，再异步杀后端 PTY；用户立刻刷新时 PTY 还没被杀掉（或 kill 失败被 catch 吞掉），刷新后 `initSessionSync` 从后端拉全量活跃会话又把还活着的会话注入回来
- **修复：删除墓碑**——`terminalStore` 新增 localStorage 墓碑集合（`cli-manager:deleted-sessions`，TTL 60s）：删除会话时同步把 session id + cwd 落盘；`discoverSession`/`restoreSessions` 对墓碑中的 id/cwd 跳过注入/恢复；`initSessionSync` 全量拉取后清理墓碑（后端已无该会话即移除，防无限累积）
- **问题二：新建通用终端（无项目/cwd、标题 Terminal）刷新后消失**——`restoreSessions` 的"孤儿清理"（无 projectId+cwd+默认标题即跳过）把用户主动新建的通用终端误当历史污染清掉；`initSessionSync` 又跳过所有 cwd=null 会话 → 两头都不恢复
- **修复：孤儿清理收窄**——只清理 `discovered: true` 的会话（跨端注入的临时会话被误持久化的残留）；用户主动新建的通用终端（discovered 未设）正常恢复
- **顺带修复一：`restorePanelSessions` 重建面板终端漏传 `panel: true`**——重建的 PTY 变主栏会话，`initSessionSync` 会把它当主栏会话重复注入；补上 panel 标记保持身份一致
- **顺带修复二：`saveSessions` 用过滤后的列表覆盖 store 实时状态**——调用方已 set 完整列表（含 discovered 跨端会话），saveSessions 再 setState 会把跨端注入的临时会话从当前 UI 误删（下次全量同步前一直缺失）；改为只持久化不覆盖
- **顺带修复三：`savePanelSessions` 未过滤 discovered**——面板里的跨端注入临时会话被误持久化，刷新后被 restorePanelSessions 重建"复活"；改为只持久化用户主动创建的会话
- **📌 本轮修复（2026-08-22）：墓碑清理逻辑反了 + PTY 每刷新泄漏一条**——日志铁证 `initSessionSync full pull {"tombstones":[]}` 墓碑被提前清空：`pruneDeletedSessions` 只保留"后端仍活跃 id"的墓碑，但用户删的会话 id 已被 pty_close 杀掉（不在后端）→ 墓碑连同 cwd 标记一起被删 → 后端残留的同 cwd 旧 PTY 刷新时全量注入 → 表现"删了又出现"。同时后端积累 44 个活跃 PTY，根因是 restoreSessions 每次刷新对 cwd=null 会话重建新 PTY（旧的不杀）→ 每刷新泄漏一条
  - **修复：墓碑不再主动 prune**——删掉 `pruneDeletedSessions` 调用，墓碑只靠 TTL 60 秒自然过期清理，cwd 墓碑能持续挡住同 cwd 残留 PTY 的注入
  - **修复：restoreSessions 优先复用后端同 id 活跃 PTY**——刷新时后端该会话还活着，直接接管（id 不变）而非 terminalCreate 重建，杜绝每刷新泄漏一条 PTY；localStorage 里的 cwd=null 通用终端刷新后以原 id 恢复，不再每刷新增加一个残留 PTY
  - **效果**：删除后刷新不再复活；新建后刷新稳定显示；后端 PTY 不再越积越多（已积累的 44 个需手动关闭标签清理）
- **🔧 再修（2026-08-22）：新建终端不按同类分组，被扔到标签栏最后**——上一轮"修复六"加的去重逻辑（防 created 广播竞态导致重复标签）引入回归：`createSession` 用**含自身**的数组算 `insertIndex`，而 created 广播通常已抢先 `discoverSession` 把新会话 append 到末尾 → 从后往前找"同组最后"第一个命中的是它自己 → 插入位置算到末尾 → 新建的通用 Terminal 没和前面同类 Terminal 排一起
  - **修复**：先 `dedup`（过滤掉已抢先注入的同 id 会话），再基于 `dedupSessions`（不含自身）计算同项目/同通用组的插入位置；分屏（`splits` 记录，不入 sessions 数组）、底部面板（append 语义）、`discoverSession` 注入（本就基于不含自身的列表）、`restoreSessions` 重组（组聚集 + 通用放最后）已排查均无此问题

### 修复：web 端终端"每词一行"（FitAddon 在不可见容器算出 cols=2 写入 PTY）

- **现象**：浏览器（127.0.0.1:17999 / 手机 cli.xyuai.me）主区域 Claude Code 等程序每个单词单独换行，桌面 dev 窗口正常
- **根因**：xterm FitAddon 的 `proposeDimensions` 在容器**不可见**（`display:none` 非活跃 tab / 浏览器加载时布局未完成宽为 0）时算出 `cols = max(2, ...)` = 2 列，该值经 `onResize → terminalResize` 写入 PTY → 终端按 2 列排版 → 每词一行；桌面端挂载时序不同所以没触发
- **修复一（前端 XTermTerminal）**：新增 `safeFit`——容器不可见时跳过 fit（保持初始 80 列）并少量重试，容器变可见后由 ResizeObserver / isActive 切换触发正确 fit；`onResize` 过滤 cols<10 / rows<2 的极端 resize 不写入 PTY；初始 resize 仅当算出的 dims 合理才发送
- **修复二（后端 manager.rs）**：`resize` 加极端值保护（cols clamp 8-1000, rows clamp 2-300），兜底其他客户端路径传入的异常尺寸
- **诊断**：fit 跳过/极端列数时打 `logWarn`（web 端走浏览器 console），便于定位剩余布局问题

### 修复：终端文字排版"堆在一起"（xterm 行距）

- xterm.js 未配 `lineHeight`（默认 1.0），Cascadia Code 字体行距偏紧，终端输出文字挤在一起
- 修复：`XTermTerminal` 加 `lineHeight: 1.2`，行距更舒适清晰（桌面 + web 端共用组件，同时生效）

### 新增：底部终端面板跨端同步（panel 标记，两端 1:1）

- **问题**：底部 VS Code 风格面板（panelSessions）此前未参与跨端同步——exe 底部面板的终端，web 端只在主栏看到，底部面板为空（显示"按 Ctrl+Shift+* 新建终端"）
- **修复**：给每个会话加 `panel: bool` 标记（Rust PtySession + SessionMeta + Created 事件；pty_create / REST /api/terminal/create 透传 panel）
- 前端 `discoverSession` 支持 panel 分支：panel=true 注入 `panelSessions`（含同 cwd 去重），否则注入主栏 `sessions`
- `initSessionSync` 全量拉取 + created 增量事件都带上 `panel`，按标记注入对应数组；`createPanelSession` 创建时传 `panel: true`
- 效果：exe 底部面板开的终端，web 端刷新/实时同步后也出现在底部面板，两端布局一致

### 新增：手机远程访问（frp 内网穿透 + HTTPS 域名）

- **架构**：手机 → `https://cli.xyuai.me` (443) → VPS nginx → 127.0.0.1:8089 → frps(7000) → 本地 frpc → 127.0.0.1:17999 → CLI-Manager web
- **零代码改动**：CLI-Manager web 默认绑 127.0.0.1:17999 即可被 frpc 转发；访问密码默认 `weilai14`（`resolve_password()` 默认值），与 dsh 一致
- **VPS 侧（154.36.178.122，复用 dsh 基础设施）**：nginx 新增 site `cli.xyuai.me` 反代 127.0.0.1:8089（含 WebSocket upgrade），certbot 签 HTTPS 证书（自动续期），iptables 仅放行 8089 本机（外部 DROP）
- **CLI-Manager 无 host 校验**（`is_authed` 只查 cookie），反代不需要像 dsh 那样改写 Host/Origin 头，登录由 CLI-Manager 自带 LOGIN_PAGE 处理，nginx 直接透传
- **本地**：`frpc.toml` 追加 `cli-manager-web` 代理（localPort=17999, remotePort=8089），开机自启 vbs 已同步更新
- **注意**：web server 随 exe 启停，主程序必须保持运行手机才能访问
- **踩坑修复**：`frpc-start.vbs` 引号坑复发（`-c """` 和 `.toml"""` 各多一个引号 → VBS 类型不匹配报错、frpc 起不来）——已修正为 `-c ""` / `.toml""`，wscript 直接跑 vbs 即可拉起

### 修复：会话共享不生效 + 关闭的终端"复制出现"（孤儿会话复活）

- **修复：exe/web 各看各的、不同步**——两端都需跑上新前后端才生效：web 端此前 serve 的是旧 `dist/`（不含跨端同步逻辑），已重新 build；exe 端 dev 进程 `App` 只在首次 mount 跑一次初始化，热更新不重跑 → 重启 exe 后即全量+增量同步
- **根因：孤儿会话被持久化后刷新"复活"**——`initSessionSync` 全量注入的孤儿终端（如无项目的 `Terminal`）本不应持久化，但用户任何操作（关标签/排序）触发 `saveSessions` 时把整个 sessions 数组写进 localStorage，刷新后 `restoreSessions` 读到旧记录 → `terminalCreate` 重建 PTY → 又出现 + 广播 created，反复"复制出现"
- **修复一：注入会话打 `discovered` 标记**——跨端发现的临时会话永不持久化（`sessionStore.saveSessions` 过滤），关闭即消失
- **修复二：恢复时清理已污染记录**——`restoreSessions` 跳过"无项目、无 cwd、默认标题"的孤儿特征记录并写回清除，已入库的污染一次性清掉，不再重建
- **修复三：closed 事件同步清持久化**——任一端关闭终端，对端收到 closed 后同时更新 sessionStore，刷新后不会恢复重建
- **修复四：关闭终端改为「先移除 UI + 立即持久化，再后台杀 PTY」**——原顺序是"先杀 PTY 再持久化"，点 × 后立即刷新时 localStorage 还是旧记录 → 刷新按旧记录重建（表现为"关闭了又复制出现"）；现改为 localStorage 同步落盘后再杀进程，关闭=真删除（`terminalStore.closeSession`）
- **修复五：恢复时后端活跃去重**——`restoreSessions` 恢复前先拉后端活跃会话列表，localStorage 里同 cwd 的记录若后端已有活跃会话则**跳过重建**（改由 `initSessionSync` 注入展示），消除"restore 重建 + 全量注入"叠加导致的同一项目终端重复出现（如"工具：网站seo ×2"）
- **修复六：createSession 与 created 广播竞态去重**——后端创建 PTY 时立刻广播 created，前端订阅者可能抢先 `discoverSession` 注入同 id 会话，而 `createSession` 原先把 sessions 直接拼入不去重 → **同一终端渲染成两个标签**；现在添加前按 id 去重（过滤抢先注入的副本，用正常版本替换），并清理重复的状态监听
- **修复七：全量注入跳过 cwd=null 孤儿**——历史测试/误操作残留的无项目通用终端（`cwd=null`）不再自动出现在标签栏，避免"点新建/看历史"时冒出多余的 Terminal 标签；用户主动新建的通用终端仍通过 created 广播实时显示（刷新后不恢复，符合临时终端语义）
- **修复八：注入同 cwd 去重**——后端可能累积多个同项目 PTY（历史刷新时 `restoreSessions` 重建新 id 但旧 PTY 未关闭），全量注入只显示该 cwd 的第一个，避免刷新后出现一堆相同项目标签；本地主动多开（`createSession` 直接添加）不受影响，panel 终端也因同 cwd 不再污染主标签栏
- **修复九：刷新后选中标签丢失**——`restoreSessions` 里"后端活跃跳过重建"的会话不在 `newIdMap`，原 activeSessionId 无法映射 → 刷新后回退选中到最后一个标签；`initSessionSync` 注入完成后按持久化的 activeSessionId 重新匹配注入的原 id 会话并修正选中，恢复刷新前的激活标签

### 新增：会话共享 / 生命周期广播（exe ↔ web 双向实时同步）

- **exe 与 web 看到同一组终端会话**：Rust PtyManager 作为唯一事实源，新增生命周期事件广播（created / closed / status），桌面走 Tauri 事件、Web 走 `/ws/sessions` WebSocket，任一端的建/关/状态变化另一端**毫秒级实时出现/消失**（`pty/manager.rs`、`web/server.rs`）
- **低频事件不卡**：广播只发"建了/关了/状态变了"这种低频小消息（一秒最多几次），与高频输出流分离；终端输出仍走既有 rAF 合并通道，高输出（`git log` 1000 条）不丢帧
- **全量 + 增量同步**：新增 `GET /api/terminal/sessions`（+ `pty_list_sessions` invoke），web 刷新后先拉全量活跃会话再订阅增量事件，重启不丢已开终端（`session_meta` 元数据 + `list_sessions()`）
- **旁路监听不侵入**：前端 `terminalStore.initSessionSync()` 只处理"远端发现的会话"（按 cwd 反查项目、同项目靠拢插入标签），本地自建/关闭走原逻辑，同 id 幂等跳过——桌面行为完全不变（`api.ts`、`terminalStore.ts`、`App.tsx`）

### 新增：历史列表加载提速（48 秒 → 秒开）

- **持久化缓存 `session_stats_cache` 表**：历史扫描结果写 SQLite（web/桌面同库），重启后按 file_mtime + file_size 双校验，未变文件直接读缓存跳过全扫（`history.rs` + migration v8）
- **单次扫描替代双扫描**：原每个 JSONL 文件被完整读两次（summary + stats），合并为一次遍历同时提取标题/计数/branch/cwd/token 统计，I/O 减半
- **rayon 并行扫描**：`history_list_sessions` 文件遍历并行化，多核加速冷启动首扫
- 效果：历史面板从冷启动 48 秒 → 秒开；`history_get_stats` 统计看板同享提速

### 新增：移动端 / 窄屏适配（手机浏览器完整可用）

- **修复：手机侧边栏展开不了**——auto-collapse 逻辑只应在首次进入窄屏时自动收起一次，之后尊重用户手动展开/收起；此前每次展开后 effect 重跑又立刻收回（`src/components/sidebar/index.tsx` 改为状态机 ref 标记）
- **侧边栏抽屉交互**：展开时右侧显示半透明遮罩，点遮罩即收起（手机 App 标准交互，随时回到终端）；展开宽度 `min(92vw,360px)` 调为 `min(82vw,360px)` 给主内容留缝隙；遮罩仅 ≤768px 生效，桌面不受影响
- **修复：折叠窄条遮挡终端左侧**——手机折叠态侧边栏是 fixed 浮层，原本直接盖在终端上遮住左侧一部分；主内容区（`.ui-main-shell`）在 ≤768px 时让出 52px 左边距，终端从窄条右侧开始、互不遮挡
- **移动端点项目/会话后侧边栏自动收起**：手机上从侧边栏打开终端或恢复会话后立即收起侧边栏，终端全屏可见，不再被遮挡
- **历史工作区「详情优先」**：手机上打开历史默认**详情全宽**（消息文字完整排版，不再被左栏挤压成短列）；点详情顶部「列表」按钮会话列表以覆盖浮层滑出、选中会话自动回详情；「关闭」按钮随时退出历史回终端（桌面端按钮隐藏、布局不变）
- **历史详情滚动优化**：消息列表滚轮加速 **2.5x**（主流 Web App 做法，Ctrl/Cmd+滚轮缩放除外）；触摸只响应垂直拖动更跟手（`touch-action: pan-y` + `-webkit-overflow-scrolling: touch`）、代码块 pre 单独放开横向触摸滑动、`overscroll-behavior: contain` 防滚动穿透
- **底部终端面板固定（像 dsh 聊天输入框）**：手机端默认固定显示底部终端面板（`bottomPanelOpen` 移动端默认 true），历史详情打开时不再被盖住、始终固定在底部；桌面端仍按用户 localStorage 记忆

### 性能与流畅度优化（主动审查）

- **修复 UTF-8 跨块乱码**：终端输出按 4096 字节切块，多字节字符跨块时每块独立解码会显示 `�`；改为**流式 TextDecoder**（`stream: true`）跨块连续解码，中文/emoji 不再乱码（`XTermTerminal.tsx`）
- **后端读块 4KB→16KB**：PTY 读线程一次读 16KB，高输出时（如 `git log` 大输出）WebSocket/事件消息数减少 4 倍，前端解码/解析次数大减；实时性不变（read 阻塞等待数据，有数据即发）（`pty/manager.rs`）
- 确认既有优化无隐患：终端输出 **rAF 批量合并写入**（一帧一次渲染）、历史详情滚动加载阈值、触摸滚动 `pan-y`、WS 订阅/xterm 实例正确清理（无内存泄漏）
- **Web 静态资源缓存头**：`index.html` 返回 `no-cache`（前端更新后刷新即生效，避免手机一直看旧版），带 hash 的 assets 返回 `immutable` 长缓存（`server.rs`）
- **修复：对话/历史页面终端看不全**——历史工作区（HistoryWorkspace）窄屏改为**全屏浮层**（`position:fixed; inset:0`，盖住主区 + 底部面板），左上角「关闭」即回到完整终端视图；左栏收窄为 `min(52vw,240px)` 给详情让位、隐藏触屏无用的拖拽手柄（`src/web/mobile.css`）
- **侧边栏浮层化**（≤768px）：脱离文档流不挤占终端，展开全宽（`min(92vw,360px)`）、收起 52px 图标窄条（保留「展开侧边栏」入口按钮），带阴影浮层
- **Git 面板覆盖式浮层**：窄屏改为右侧（或左侧）滑出覆盖终端（`min(94vw,380px)`），终端始终全宽；**手机默认收起**（`isOpen` 初始值按视口判断），桌面保持默认展开不受影响
- **顶栏瘦身**：浏览器端标题栏压至 30px；工具栏（新建/模板/历史）窄屏只留图标
- **弹窗自适应**：ConfigModal 等固定 420px 弹窗收窄为 `min(94vw,420px)`；命令面板顶部留白减少
- **安全区与滚动**：`viewport-fit=cover` + 底部 `env(safe-area-inset-bottom)`、body 滚动锁定防双滚动条、toast 居中显示
- **index.html**：`lang=zh-CN` + `theme-color` 深色
- 新增 `src/web/mobile.css`（响应式规则集中一处），桌面窗口 >768px 完全不受影响

### 新增：Web 模式 Phase 2（全功能收敛，Web 与 exe 同一套 UI）

- **Web 复用完整 App**：浏览器访问 17999 渲染与桌面完全相同的完整界面（侧边栏/终端标签/历史/统计/Git 面板/文件树/设置全部可用），不再用 Phase 1 的精简 WebApp；桌面专属能力（窗口控制、系统对话框、外部终端、系统剪贴板）在 Web 下自动降级提示
- **SQLite SQL 代理（核心）**：`src/lib/db.ts` 统一接口，Web 下 `execute/select` 走后端 `/api/db/execute|select`（rest.rs 把 `$N` 占位符转 rusqlite `?N`，5 个 store 零改动），桌面走 tauri-plugin-sql 行为不变
- **plugin-store 兼容层** `src/web/storeCompat.ts`：settings/session/sync 三个 store 的 `Store.load` 在 Web 下落到 localStorage，桌面走真实 plugin-store，UI 状态（主题/侧栏/会话/同步配置）跨端持久化
- **api.ts 补全全部命令双模式**：check-paths-exist、set-debug-logging、git（status/init/diff/file-log）、文件树（list/read/write/create/delete/rename/copy/move/sqlite）、history 5 命令、sync（test/upload/download）、get-app-version；桌面 invoke / Web REST 自动分流
- **后端 REST 路由补齐**：`/api/db/*`、`/api/fs/*`、`/api/git/*`、`/api/file-tree/*`、`/api/history/*`、`/api/sync/*`、`/api/version`、`/api/logging/set-debug`，全部复用现有纯函数命令，复用同一 cli-manager.db（Web 与桌面数据互通）
- **修复 db_select 响应格式**：SQL 代理 select 返回干净的 `[...]` 数组（此前误包 `{"Ok":[...]}`）；execute 返回 `{"rowsAffected":N}`
- **降级清单**：`open_windows_terminal`/`open_in_vscode`/`open_in_explorer`（Web 提示去桌面操作）、plugin-dialog 目录选择（提示手动输入路径）、plugin-opener（改 `window.open`）、系统剪贴板读文件（Web 返回空）、窗口控制按钮（Web 隐藏）、tauri 日志插件（Web 回退 console）

### 新增：Web 模式（Phase 1 终端闭环，dsh web 同款）

- **双模式共存**：同一套前端 + 同一 Rust 核心，运行时自动切换传输层。桌面（Tauri）走 invoke/事件，浏览器走 REST/WebSocket，桌面行为完全不变
- **Web 服务**：启动时内嵌 axum 服务器，固定端口 **17999**，默认绑定 127.0.0.1，`CLI_MANAGER_WEB_HOST=0.0.0.0` 开启局域网；启动日志打印地址 + 随机访问令牌
- **认证**：静态登录页（token 输入 → cookie，30 天免登）；无 token / 错 token 访问返回登录页；REST 与 WebSocket 均校验（cookie 或 `?token=`）
- **Web 终端闭环**：浏览器/手机访问后显示项目列表（只读）→ 点项目在对应目录开终端（xterm.js + WebSocket 输出流 + REST 输入），支持多终端标签、关闭、退出登录；项目配置了启动命令则自动执行
- **API 抽象层** `src/lib/api.ts`：`isTauri()` 检测 + terminal 系列（create/write/resize/close/status）与事件监听（output/status）统一封装，桌面/Web 共用一套代码
- **前端分流**：`main.tsx` 按 `isTauri()` 渲染完整 App 或精简 WebApp（`src/web/`）
- **移动端适配**：窄屏（≤720px）项目列表自动折叠为左侧浮层，优先全屏终端

### 变更：Web 认证从随机 token 改为固定密码（dsh 同款）

- **固定密码 `weilai14`**：默认访问密码为 `weilai14`（与 dsh 一致），可用环境变量 `CLI_MANAGER_WEB_PASSWORD` 覆盖；启动日志打印 `访问密码：xxx`（不再生成随机 token）
- **登录页改为密码登录**：提交时先 `POST /api/login` 校验，密码正确才写入 cookie（`cli_manager_password`）并跳转，错误直接提示「密码错误」，不会像旧 token 方案那样存错值卡在登录页
- **cookie 30 天免登**，退出登录清除 cookie；WebSocket 支持 `?password=` 认证
- **移除 `rand` 依赖**（不再需要随机 token）

### 修复：PTY 会话退出检测（Windows ConPTY 读端不返回 EOF）

- **根因**：portable-pty 内部用无名管道作为 ConPTY 输出端，子进程自然退出（如输入 `exit`）后 conhost 不会关闭写端，`reader.read()` 永远等不到 EOF，会话状态卡在 `running`
- **修复**：每个会话新增 watchdog 线程轮询 `child.try_wait()`，检测到进程退出即移除 session（drop master → ClosePseudoConsole → 唤醒读线程走正常退出流程）；状态/退出码正确更新，WebSocket 正常收到 `type=status` 消息
- **桌面端同样受益**：此前只有 `close()` 主动杀进程才能结束会话，现在输入 `exit` 也能正确标记退出

### 新增：侧边栏项目「近期对话」（参考 dsh 侧边栏工作区）

- **项目节点内嵌近期对话折叠区**：每个项目节点左侧复用**状态图标位置作为展开/收起按钮**（右箭头 ▸ 旋转 90° 表示展开，运行状态点叠加在按钮右上角，点击即可展开/折叠，即使显示绿色圆圈也能点击展开），再点会话直接打开历史会话详情（复用历史工作区）
- **默认展开 3 条（仅近两天活跃项目）**：**只有近两天内有会话的项目**默认直接展示最近 3 条对话，无需点击即可看到"刚才聊了啥"；近两天无会话的项目默认折叠，避免侧边栏被大量展开挤爆；超过 3 条显示「展开 N 条」；展开/折叠状态持久化（localStorage）
- **时间在右侧**：会话行左侧为标题（截断），右侧为相对时间（刚刚/5分钟/3小时/2天），符合 dsh 排版
- **数据源可切换**：侧边栏标题栏新增数据源下拉（Claude / Codex / 全部），**默认 Claude**（CLI-Manager 主要管理 claude/codex 终端）；切换即时生效并持久化
- **会话行信息**：紧凑相对时间 + 来源标记（全部模式下显示 C/X 徽标）+ hover 显示完整标题与绝对时间
- **路径匹配**：Claude 用 project_key 编码匹配（`E:\E-Code\CLI-Manager` ↔ `e--e-code-cli-manager`）；Codex 用会话记录的工作目录 cwd 匹配
- **点击会话 = 一键 resume（类似 dsh）**：点击任意历史会话，在项目目录打开对应 CLI 终端并**自动执行 resume**（Claude → `claude --resume <session_id>`，Codex → `codex resume <session_id>`），直接进入该会话历史，省去「cd 项目 → 启动 claude → /resume」的手动步骤
- **修复 resume 终端转录保存警告**：PTY 会继承 Claude Code 的 `CLAUDE_CODE_CHILD_SESSION` 环境变量，导致在其中启动 claude 被识别为子会话、Transcript saving 关闭；已在 PTY 创建时显式移除该变量（`src-tauri/src/pty/manager.rs`）
- **会话行缩进修复**：会话行缩进改为随项目层级动态计算（永远位于项目名右侧 10~12px），不再出现会话行比项目名更靠左的错位；项目名整体左移利用删除箭头后的空隙
- **后端增强**：`history_list_sessions` / `history_get_session` 新增 `cwd` 字段（从 Codex `session_meta` 与 Claude 会话提取），供 Codex 会话精确关联项目

### 修复：Git 时间线跟随项目 & 实时同步 & 代码语法高亮 & 文件内容实时刷新

- **Git 时间线只属于整个项目**：点击具体文件时不再清空时间线（之前点击文件会变"暂无提交记录"）；只有切换项目时才重置
- **时间线实时同步**：自动刷新（5s）时静默刷新提交历史，push / commit 后无需手动刷新面板即可看到最新
- **代码语法高亮**：文件预览从纯文本升级为 highlight.js 语法高亮（ts/tsx/js/json/py/rs/md/yaml/toml/rust/cpp/go/php 等 20+ 语言），配色跟随应用深浅主题（深色 Tokyo Night 风 / 浅色 GitHub 风），支持自动按扩展名识别语言
- **打开文件内容实时刷新**：AI 或其他软件修改当前打开的文件后，3 秒内自动同步到预览（静默刷新不闪加载态、内容无变化不重渲染；编辑中/图片/SQLite 自动跳过，避免覆盖正在编辑的内容）

### 修复：快捷键区分 & Git 时间线拖拽 & 底部集成终端面板

- **`Ctrl+T`**：新建默认通用终端（纯终端，不绑定项目）
- **`Ctrl+Shift+\``**：VS Code 风格底部集成终端面板——按一次唤醒面板并在其中新建终端，再按继续添加；面板可拖拽调整高度、可关闭
- **底部面板**：独立终端实例管理，标签栏 + 终端内容，持久化开关和高度
- **终端标签显示修复**：所有标签始终可见（不按项目过滤），恢复 31eed75 时的原始逻辑
- **Git 时间线拖拽修复**：上面文件区域 flex 修复 + 方向修正（下=缩小）+ 持久化到 localStorage

### 新增：VSCode 风格终端快捷键 & Git 文件时间线 & SQLite 数据库预览

- **分屏终端快捷键**：新增 `splitTerminal`（默认 Ctrl+Shift+5）和 `newProjectTerminal`（默认 Ctrl+Shift+N）快捷键，可在设置页面自定义
  - 分屏终端快捷键：在当前活跃终端上水平分屏
  - 当前项目新建终端快捷键：在当前活跃项目的上下文中新建终端（继承项目路径、Shell、环境变量）
- **Git 文件时间线**：在 Git 面板的右侧文件树底部展示文件提交历史（VSCode 风格），选中文件后自动加载时间线
  - 按日期分组展示提交记录（相对时间显示，如"3 天前"）
  - 每条提交显示 hash、作者、提交信息
  - 支持折叠/展开，自动关联当前项目路径
  - 后端新增 `git_file_log` 命令
- **SQLite 数据库文件预览**：点击 `.db`/`.sqlite`/`.sqlite3` 文件时自动读取并渲染为表格
  - 展示所有用户表名、列信息（名称+类型）、行数据（最多 100 行）
  - 支持搜索过滤表名/列名/数据内容
  - 支持展开/折叠表详情
  - 后端新增 `read_sqlite_db` 命令（基于 rusqlite）

### 修复：标签切换同步、终端自动分组、快捷键全局响应

- **标签切换同步**：切换终端标签页时，自动清除右侧面板的文件预览（项目概览等），确保内容与新项目同步
- **新建终端自动分组**：新建终端始终创建通用 Terminal（无 projectId），`createSession` 自动将同类标签归组；恢复会话时也会按 projectId 重组排序，通用 Terminal 统一放在末尾
- **快捷键全局响应**：Ctrl+Shift+T（新建终端）快捷键提前到焦点检查之前处理，在文件树、Git Changes等区域焦点时也能正常创建新终端

### 新功能：Git 面板快捷初始化仓库

- **未初始化 Git 的项目**：Git 面板显示友好的提示 + "初始化 Git 仓库"按钮，点击即可快速 `git init`
- 后端新增 `git_init` 命令（异步执行、无黑窗口），初始化后自动刷新 Git 状态和文件树

### 文件树增强：右键菜单、F2 重命名、复制/剪切/粘贴

- **右键空白区域**：在文件树空白区域右键，可快捷新建文件/文件夹（仅显示新建选项）
- **F2 重命名**：选中文件/文件夹后按 F2 键，内联输入框直接重命名，Enter 确认 / Escape 取消
- **复制/剪切/粘贴**：
  - Ctrl+C 复制文件，Ctrl+X 剪切文件，Ctrl+V 粘贴到选中目录
  - 剪切状态的文件显示半透明效果
  - 右键菜单新增"复制"、"剪切"、"粘贴"选项
- **打开所在路径**：右键菜单新增"打开所在路径"，可在 Windows 文件资源管理器中打开文件/文件夹所在的目录
- 后端新增 `copy_file`（递归复制目录）和 `move_file`（跨盘自动 fallback）命令

### Git 面板宽度持久化

- Git 面板整体宽度现在会持久化保存，重启后恢复上次调整的宽度

### Git 面板自动刷新静默化

- 自动刷新（每 5 秒轮询 Git 状态）改为静默执行，不再触发刷新按钮的旋转动画
- 仅在用户手动点击刷新按钮时才显示 loading spinner，避免分散注意力

### Git 面板 Markdown 文件预览渲染

- Git Changes 面板预览 `.md` 文件时，使用 `react-markdown` 将原始 Markdown 渲染为富文本格式
- 支持标题、加粗、列表、代码块、引用、表格等 Markdown 语法的渲染显示
- 渲染样式与当前主题配色适配，提供更好的可读性体验

### 项目启动方式下拉选择

- 将侧栏底部的"外部终端"开关改为**下拉选择菜单**，支持 4 种启动方式：
  - **内置终端**：应用内嵌终端（默认）
  - **外部终端**：Windows Terminal
  - **VS Code**：使用 `code` 命令打开项目文件夹
  - **文件资源管理器**：使用系统资源管理器打开文件夹
- 选项支持持久化保存，重启应用后保留用户选择
- 设置页面同步更新，"终端与侧栏"区块改为卡片式选择器
- 后端新增 `open_in_vscode` 和 `open_in_explorer` Tauri 命令
- 迁移旧版 `useExternalTerminal` 布尔值到新的 `externalTerminalMode` 枚举

### 修复浅色终端主题 ANSI 彩色文字对比度不足

- **问题原因**：浅色终端主题（Warm Paper / Cream Green / Ink Red / SaaS Analytics Dashboard / Tokyo Night Light）的 ANSI 色板颜色过浅（黄色、绿色、蓝色等），与浅色背景对比度不足（< 4.5:1），导致 Claude Code 等工具输出的彩色内容几乎不可见，选中后才因反色变清晰
- **修复范围**：全部 5 个浅色主题的 ANSI 标准色（0-7）和亮色变体（8-15）整体加深 20-35%，确保所有颜色与背景对比度 ≥ 4.5:1（WCAG AA 标准），同时保持各主题原有色系风格不变

### 修复终端低对比度文字（如 Claude Code 浅灰色预览内容）不可见

- **问题原因**：Claude Code 使用 truecolor/RGB 硬编码浅灰色（≈ #999 级别）显示文件内容预览，这类颜色不在终端主题的 ANSI 色板内，不受主题控制，对比度仅约 3:1 → 几乎不可见
- **修复方案**：xterm.js 的 `minimumContrastRatio: 4.5` 选项可自动提升所有文字（包括 truecolor 硬编码颜色）的对比度至 WCAG AA 标准。但该选项仅 Canvas 渲染器支持，WebGL 不支持。已移除 `WebglAddon`，改用默认 Canvas 渲染器 + `minimumContrastRatio: 4.5`
- **影响**：Canvas 渲染器相对 WebGL 在极大规模输出场景下性能略低，但文字始终可读的收益远大于性能差异

## [V0.0.14] - 2026-05-14

### 修复 Git 面板中文文件名显示乱码与跨项目数据串扰

- **跨项目数据串扰**：`loadStatus`/`loadTree` 异步 invoke 存在竞态条件，切换项目后旧请求响应会覆盖当前项目的 git 数据。引入请求序列号（`_gitRequestSeq`/`_treeRequestSeq`）丢弃过期响应
- **中文文件名乱码**：git 默认 `core.quotepath=true` 会把中文文件名的 UTF-8 字节编码为八进制转义（如 `"\346\233\264\346\226\260\346\227\245\345\277\227.md"`），前端显示异常。在 `run_git` 中全局添加 `-c core.quotepath=false`，git 直接输出原始 UTF-8 文件名

## [V0.0.13] - 2026-05-10

### 修复快捷键冲突

- 修复 Ctrl+Tab / Ctrl+Shift+Tab 切换标签时按键会泄漏到 PTY 子进程的问题，避免触发终端内 Claude Code 等工具的快捷键冲突
- 在全局快捷键匹配 Tab 切换时增加 `e.stopPropagation()`，彻底阻止按键事件传播到 xterm 终端，防止误发到子进程
- 关闭终端标签页时不再弹出"终端写入失败"的错误提示（session not found 是关标签时的正常竞态，仅记录日志不弹 toast）
- 修复终端输入重复（"claudeclaude"）和部分终端无法加载的问题：React StrictMode 下 `listen()` 是异步的，cleanup 时 `unlisten` 尚未赋值导致 PTY 输出监听器泄漏，泄漏的监听器与新监听器共享 `outputQueueRef` 造成输出重复消费。通过 `disposed` 标志位确保异步 `.then()` 回调中也能正确移除泄漏监听器

## [V0.0.12] - 2026-04-29

### 性能优化：修复主线程阻塞导致的 UI 无响应

#### 问题原因
程序频繁出现"未响应"状态，但 CPU/内存占用正常。根因是 **Rust 后端在 Tauri 主线程上执行同步阻塞 I/O**，而非使用异步任务。

#### 后端修复（Rust）
- **`history.rs`**：所有 history 命令（`history_list_sessions`、`history_get_session`、`history_search`、`history_list_prompts`、`history_get_stats`）现在使用 `tokio::task::spawn_blocking` 包裹文件扫描和解析操作，避免阻塞主线程
- **`file_tree.rs`**：所有文件操作命令（`list_project_files`、`read_file_content`、`write_file_content`、`create_file`、`create_folder`、`delete_file`、`rename_file`）改为 async 并使用 `spawn_blocking`
- **`git.rs`**：`git_status` 和 `git_diff` 命令改为 async 并使用 `spawn_blocking`，避免同步执行外部 git 进程阻塞主线程
- **`fs.rs`**：`check_paths_exist` 使用 `spawn_blocking` 包裹路径检查

#### 前端优化（TypeScript）
- **`XTermTerminal.tsx`**：PTY 输出事件处理增加批量写入队列，通过 `requestAnimationFrame` 合并多个小 chunk，减少每帧解码次数，提升大量输出时的渲染性能

## [V0.0.11] - 2026-04-28

### 终端标签页快捷切换

- `Ctrl+Tab` / `Ctrl+Shift+Tab` 切换标签页现在全局生效（包括 xterm 终端聚焦时），与 Chrome 行为一致
- 切换标签后标签栏自动滚动到激活标签位置（smooth + inline center），解决标签过多时切换后不可见的问题

## [V0.0.10] - 2026-04-26

### Git Changes 面板功能增强

#### 新建文件
- 新增 `src-tauri/src/commands/file_tree.rs`：`create_file` 命令，支持创建新文件
- Git 面板头部新增"新建文件"按钮，点击展开输入框
- 支持输入文件名或相对路径，自动拼接项目根目录
- 创建后自动刷新文件树和 Git 状态

#### 复制文件路径（右键菜单）
- 文件列表支持右键菜单，包含以下选项：
  - 复制路径（完整路径）
  - 复制相对路径（相对于项目根目录）
  - 复制文件名
- 新增 `src/components/git/FileContextMenu.tsx` 右键菜单组件

#### 文件详情展开位置优化
- 文件内容预览从右侧列移至左侧 Git 列
- 点击文件查看详情时，右侧文件列表保持不变
- 用户可以同时查看文件内容和浏览其他文件

#### 文件编辑与保存
- 新增 `src-tauri/src/commands/file_tree.rs`：`write_file_content` 命令，支持写入文件内容
- 文件内容预览支持编辑模式，点击编辑按钮进入编辑
- 文本文件可直接在 textarea 中修改内容
- 支持 Ctrl+S 快捷键保存文件
- 保存后自动刷新 Git 状态检测变更

#### 文件树自动同步
- 修复右侧文件树不自动刷新的问题
- `gitStore.startAutoRefresh` 现在同时刷新 Git 状态和文件树
- 外部创建/删除/修改文件后，文件树会自动同步更新

#### 文件操作增强
- 新增 `src-tauri/src/commands/file_tree.rs`：`delete_file` 和 `rename_file` 命令
- 右键菜单新增"重命名"和"删除"功能
- 重命名支持行内编辑，按 Enter 确认、Esc 取消
- 删除前有确认提示，防止误操作
- 新建文件现在基于当前选中的目录层级
- 修复空文件无法读取的问题（显示"无法读取文件内容"）

## [V0.0.9] - 2026-04-24

### HMR 热加载修复

- 修复 vite.config.ts：本地开发时显式配置 HMR WebSocket（protocol/ws, host/localhost, port/1420），替代之前的 undefined 自动检测，解决 Windows WebView2 环境下 WebSocket 连接不稳定导致 HMR 失效的问题
- 修复 host 配置：从 host || false 改为 host || localhost，确保 Vite 绑定到正确的本地地址
- 新增 cors: true，确保 WebView2 能正常建立跨源连接
- watch.ignored 补充忽略 node_modules，减少不必要的文件监听开销

### Git Changes 面板增强

- 新增文件树面板：展示完整项目文件结构，支持展开/折叠目录
- 文件树集成 Git 状态：彩色徽章 (M/A/D/U/R) 显示文件变更状态，附带增删行数统计
- 点击文件树节点直接在右侧列预览文件内容，支持一键复制
- **图片预览**：点击 PNG/JPG/GIF 等图片文件显示真实图片预览，而非"二进制文件"占位文本
- Git 状态自动刷新：每 5 秒自动检测文件变更，无需手动刷新
- 字体优化：Git Changes 列表和文件树字体从 11px/12px 统一调大到 13px，提升可读性

### 窗口状态修复

- 修复刷新页面后窗口非最大化的问题：非紧凑模式下若窗口已最大化则不再重置尺寸

## [V0.0.9] - 2026-04-21

### 精简模式启动器

- 新增精简模式：隐藏内嵌终端，并将项目启动行为切换为外部终端启动
- 将精简模式入口移动到主页面侧栏底部，并统一“外部终端”和“精简模式”的卡片样式
- 调整精简模式的窗口宽度切换逻辑：开启时收窄到 350，关闭时恢复到进入前宽度
- 同步更新本地项目说明和忽略规则等当前工作区内的相关改动
## [V0.0.8] - 2026-04-02

### 版本号显示与更新检测

- 新增 `src-tauri/src/commands/version.rs`：`get_app_version` command，返回应用版本号与名称。
- 新增 `src/stores/updateStore.ts`：更新状态管理，支持检查更新、状态流转、错误处理。
- 新增 `src/components/settings/AboutSection.tsx`：设置页面「关于」区块，显示当前版本号与检查更新按钮。
- 修改 `src/components/settings/pages/GeneralSettingsPage.tsx`：底部集成 AboutSection 组件。
- 更新检测通过 GitHub API（`dark-hxx/CLI-Manager` 仓库）获取最新 Release，支持版本比较与 Release Notes 展示。
- 有新版本时显示版本卡片，点击「下载更新」通过 `tauri-plugin-opener` 打开浏览器。

## [V0.0.7] - 2026-03-31

### WebDAV 云同步

- 新增 `src-tauri/src/webdav/` 目录：WebDAV 客户端实现，支持 CONNECT/GET/PUT/DELETE 请求。
- 新增 `src-tauri/src/sync/` 目录：同步数据打包、解包、冲突检测逻辑。
- 新增 `src-tauri/src/commands/sync.rs`：`sync_test_connection` / `sync_upload` / `sync_download` Tauri commands。
- 新增 `src/stores/syncStore.ts`：同步状态管理，支持 WebDAV 配置、上传/下载、冲突解决。
- 新增 `src/components/settings/pages/SyncSettingsPage.tsx`：WebDAV 配置页面，支持 URL、用户名、密码输入与连接测试。
- 新增 `src/components/sidebar/SyncStatusIndicator.tsx`：侧栏底部同步状态指示器，显示同步状态、上次同步时间、上传/下载按钮。
- SQLite migration v7：新增 `sync_meta` 表，存储设备 ID 与最后同步时间。
- 同步范围：项目、分组、命令模板；支持冲突检测与本地/远程优先解决策略。

### 终端会话恢复

- 新增 `src/stores/sessionStore.ts`：使用 `tauri-plugin-store` 持久化终端会话元数据到 `sessions.json`。
- 修改 `src/lib/types.ts`：`TerminalSession` 扩展 `cwd`/`shell`/`envVars`/`startupCmd` 字段；新增 `PersistedSplit` 类型。
- 修改 `src/stores/terminalStore.ts`：新增 `restoreSessions` 方法，刷新后重建 PTY 并恢复分屏布局；应用关闭时清除持久化数据。
- 修改 `src/App.tsx`：初始化流程加载 `sessionStore` 与 `syncStore`，调用 `restoreSessions` 恢复终端。

## [V0.0.6] - 2026-03-26

### UI Refactor
- 设置系统完成容器拆分：新增 `src/components/settings/` 下布局、导航、顶部栏与四个页面（通用/终端主题/快捷键/命令模板），`SettingsModal` 改为页面级容器。
- 设置弹层改为全屏覆盖并保留系统标题栏区域，修复打开设置后右侧大面积留白与布局错位问题；`SettingsModal` 通过 `Portal` 挂载，避免受侧栏容器裁剪影响。
- 主界面按 `prototype/风格/DESIGN.md` 重构视觉体系：落地 Surface Layering、No-Line Rule、Primary 渐变 CTA、Glass 浮层与统一状态层级。
- 侧栏与终端工作区重构：`Sidebar`、`ProjectTree`、`TreeNodeItem`、`TerminalTabs`、`WindowTitleBar`、`EmptyState` 样式统一，去除硬分割线，改为背景层级区分。
- Command Template / Command History 面板样式统一为玻璃浮层；上下文菜单、按钮、输入框、分段控件统一交互反馈与 focus ring。

### 主题与可读性修复
- 修复“浅色应用 + 黑色终端”场景下终端空态文案对比度不足问题：新增 inverse 文本 token，并为终端空态启用高对比模式。
- 增强“配色方案卡片”选中态可见性：增加明显高亮环、选中徽标与色块强化，提升当前方案识别效率。
- 修复配色联动问题：浅色配色方案不再固定红色强调色，左侧树与选中态颜色随 `warm-paper / cream-green / ink-red` 方案切换。

### 其他
- 终端主题预设补充元数据（`family` / `tone`）用于主题页分类展示与筛选。
- 命令模板作用域支持强化（全局/项目/会话）并补充相关设置页交互收口。

## [V0.0.5] - 2026-03-25

### 分析看板图表升级（S1~S4）

#### S1：趋势 + Token 构成
- 新增 `src/components/stats/StatsTrendChart.tsx`：会话/消息趋势组合图，支持 hover、键盘聚焦与日期下钻。
- 新增 `src/components/stats/StatsTokenDonut.tsx`：输入/输出 Token 环形构成图。
- `src/components/stats/StatsPanel.tsx`：接入 C1/C2/C3 到主分析区。

#### S2：项目与模型构成
- 新增 `src/components/stats/StatsProjectBar.tsx`：项目活跃 TopN 横向柱图，支持点击柱条按项目过滤。
- 新增 `src/components/stats/StatsModelComposition.tsx`：模型构成图（前 5 模型 + 其他合并）。
- `src/components/stats/StatsPanel.tsx`：接入 C4/C5 图表组件。

#### S3：热力图统一交互
- `src/components/stats/TimelineHeatmap.tsx`：统一图表交互样式（hover/selected 高亮、键盘方向键导航、Enter/Space 下钻、增强 a11y 标签）。

#### S4：后端扩展并落地
- `src-tauri/src/commands/history.rs`：扩展 `history_get_stats` 返回字段：
  - `daily_series`
  - `source_distribution`
  - `project_efficiency`
  - `hourly_activity`
- `src/lib/types.ts` + `src/stores/historyStore.ts`：补充新字段类型定义与归一化。
- 新增图表组件：
  - `src/components/stats/StatsTokenTrendChart.tsx`（C7 Token 日趋势）
  - `src/components/stats/StatsSourceComparisonChart.tsx`（C8 来源对比）
  - `src/components/stats/StatsProjectEfficiencyScatter.tsx`（C9 项目效率散点）
  - `src/components/stats/StatsHourlyActivityChart.tsx`（C10 活跃时段分布）
- `src/components/stats/StatsPanel.tsx`：接入 C7~C10。

### 分析看板

#### 历史统计后端
- `src-tauri/src/commands/history.rs`：新增 `history_get_stats`，支持按来源/项目/时间范围聚合历史会话统计。
- 统计维度包含：会话数、消息数、输入/输出 Token、项目活跃排行、模型占比、日级热力图数据。
- `src-tauri/src/lib.rs`：注册 `history_get_stats` command。

#### 前端数据与类型
- `src/lib/types.ts`：新增 Stats 相关类型（项目排行、模型占比、热力图、整体 payload）。
- `src/stores/historyStore.ts`：新增 `loadingStats`、`stats`、`loadStats`，并补充后端返回结构归一化。

#### 分析看板 UI
- 新增 `src/components/stats/StatsPanel.tsx`：统计卡片、项目排行、模型占比、日期会话清单。
- 新增 `src/components/stats/TimelineHeatmap.tsx`：活跃热力图，支持点击日期。

#### 入口与挂载调整
- `src/components/sidebar/index.tsx`：新增看板入口按钮，位置在“设置”按钮左侧。
- `src/App.tsx`：全局挂载 `StatsPanel`，避免只覆盖侧边栏区域。
- `src/components/HistoryWorkspace.tsx`：移除历史详情区内的看板入口，防止入口重复。

### 核心增强

#### 历史会话列表与交互
- `src/components/HistoryWorkspace.tsx`：新增会话时间分组（Today/Yesterday/This Week/This Month/Earlier）
- `src/stores/settingsStore.ts`：新增 `historySidebarWidth`，历史侧栏宽度可持久化
- `src/components/HistoryWorkspace.tsx`：优化左右拖拽性能（拖动过程帧节流，松手后持久化）
- `src/components/HistoryWorkspace.tsx`：修复拖拽宽度计算问题（相对容器左边界计算），恢复可拖动性
- `src/components/HistoryWorkspace.tsx`：移除分支筛选（历史日志分支值稳定性不足）

#### Diff 视图增强
- 新增 `src/components/history/DiffModal.tsx`：支持 Unified Diff 与 Codex `*** Begin Patch` 风格展示
- `src/components/HistoryWorkspace.tsx`：接入 Diff 入口与“跳回触发消息”联动
- `src/components/history/DiffModal.tsx`：新增行级高亮（新增/删除/hunk/header）
- `src/components/history/DiffModal.tsx` + `src/App.css`：修复横向滚动体验，代码块内独立滚动并保留可见滚动条样式

#### 历史解析兼容增强
- `src-tauri/src/commands/history.rs`：增强 `parse_message`，支持从 `custom_tool_call` / `tool_call` / `file-history-snapshot` 中提取 patch 内容
- `src-tauri/src/commands/history.rs`：新增 `looks_like_patch` 规则，提升 diff 命中率并降低无关内容噪声

#### 模板作用域增强
- `src/stores/templateStore.ts`：新增会话级模板（内存态）与生命周期清理逻辑
- `src/components/CommandTemplatePanel.tsx`：模板创建支持全局/项目/会话作用域
- `src/components/CommandPalette.tsx`：模板检索按当前项目 + 当前会话上下文合并

### 验收

#### 历史会话后端能力
- 新增 `src-tauri/src/commands/history.rs`，提供 `history_list_sessions`、`history_get_session`、`history_search` 三个 Tauri commands
- 支持扫描 Claude 与 Codex 的本地会话 JSONL 文件，提取消息、标题、时间、分支等摘要信息
- `src-tauri/src/commands/mod.rs` / `src-tauri/src/lib.rs` 注册历史命令
- SQLite migration v6：新增 `session_meta` 表与索引（别名、收藏、标签等会话元数据）

#### 历史会话前端工作区
- 新增 `src/stores/historyStore.ts`，统一管理历史工作区状态、会话列表、全局搜索、会话详情与元数据更新
- 新增 `src/components/HistoryWorkspace.tsx`，支持：
  - 来源筛选（Claude/Codex）
  - 全局搜索命中跳转
  - 会话内搜索高亮与上下跳转
  - 别名/标签编辑与收藏
- `src/components/TerminalTabs.tsx` 集成 History 入口按钮并支持切换历史工作区
- `src/components/CommandPalette.tsx` 新增“打开历史会话”动作
- `src/hooks/useKeyboardShortcuts.ts` 新增：
  - `Ctrl+K` 打开历史会话并聚焦全局搜索
  - `Ctrl+F` 在历史工作区内聚焦会话内搜索
- `src/lib/types.ts` 新增 History 相关类型定义

#### 其他
- `src-tauri/.gitignore` 增加 `/target-check*/`，避免临时校验目录入库

## [V0.0.4] - 2026-03-18

### UI 优化（按 `ui-optimization.md` 实施）

#### 设计系统与视觉统一
- `App.css` 重构为 Tailwind CSS 4 `@theme` Token 模式，统一主题色与动画时长变量
- 新增 `lucide-react` 图标体系，替换主要内联 SVG，统一图标尺寸与线宽风格
- `App.tsx` 挂载 `sonner` 的 `<Toaster />`，建立全局通知能力（含主题适配）

#### 侧边栏架构重构
- `Sidebar.tsx` 拆分为 `src/components/sidebar/` 模块化结构（`index.tsx` + `TreeNodeItem.tsx` + `TreeContext.tsx`）
- 新增树操作上下文 `TreeContext`，减少层层透传回调，提升可维护性
- 新增侧边栏拖拽调宽（180-500px）并持久化到 `settingsStore.sidebarWidth`

#### 交互体验增强
- 新增 `src/components/ui/EmptyState.tsx` 与 `src/components/ui/Skeleton.tsx`，用于终端空态与项目区加载态
- `TerminalTabs.tsx` 终端空态升级，提供显式引导动作
- `ConfigModal.tsx` / `ConfirmDialog.tsx` / `SettingsModal.tsx` / `CommandPalette.tsx` 等组件统一进入动画
- `src-tauri/tauri.conf.json` 增加窗口最小尺寸（`minWidth: 800`, `minHeight: 500`）

### Bug 修复
- **[High]** 终端 Tab 切换后内容混乱
  - `XTermTerminal.tsx`：ResizeObserver 回调增加可见尺寸守卫，隐藏 Tab 不再向 PTY 发送 `0 cols/rows`
  - `XTermTerminal.tsx`：新增激活态重算逻辑，Tab 切回时主动 `fit()` 恢复终端网格
  - `SplitTerminalView.tsx` / `TerminalTabs.tsx`：透传 `isActive` 至终端组件
- **[High]** 内置终端在底部输入中文时，候选框触发界面抽搐变形
  - `XTermTerminal.tsx`：`fit()` 改为 `requestAnimationFrame` 合并调度，避免高频重复重排
  - `XTermTerminal.tsx`：ResizeObserver 增加尺寸去重（微小抖动不触发 fit）
  - `XTermTerminal.tsx`：输入法组合输入（`compositionstart/end`）期间暂停自动 fit，结束后一次性重算
- **[Medium]** 外部终端启动失败缺少可见反馈
  - `externalTerminal.ts`：启动异常从控制台日志升级为 `toast.error` 用户提示

## [V0.0.3] - 2026-03-16

### 功能扩展

#### 3.2 终端分屏
- 新增 `src/components/SplitTerminalView.tsx` — 分屏渲染组件，支持水平/垂直分割，可拖拽分隔条调整比例（20%-80%）
- 修改 `src/stores/terminalStore.ts` — 新增 `SplitState` 类型、`splits` 状态、`splitTerminal`/`unsplitTerminal`/`setSplitRatio` 方法
- 修改 `src/components/TerminalTabs.tsx` — 用 SplitTerminalView 替换直接渲染，右键菜单增加分屏/取消分屏选项

#### 3.3 命令面板（Ctrl+P）
- 新增 `src/components/CommandPalette.tsx` — 全局命令面板，模糊搜索项目/命令模板/操作，键盘导航（↑↓ 选择、Enter 执行、Escape 关闭）
- 修改 `src/hooks/useKeyboardShortcuts.ts` — `Ctrl+P` 触发命令面板，不受输入框焦点影响
- 修改 `src/stores/settingsStore.ts` — 新增 `commandPalette` 快捷键，加载时合并新旧快捷键配置防止字段缺失
- 修改 `src/components/SettingsModal.tsx` — 快捷键设置面板增加"命令面板"项
- 修改 `src/App.tsx` — 挂载 CommandPalette 组件

#### 终端 Tab 拖拽排序
- 修改 `src/stores/terminalStore.ts` — 新增 `reorderSessions` 方法
- 重写 `src/components/TerminalTabs.tsx` — 提取 `SortableTab` 组件，集成 dnd-kit 水平拖拽排序，5px 激活距离，拖拽半透明反馈

### 外部终端增强
- 新增 `src-tauri/src/commands/shell.rs` — `open_windows_terminal` Tauri command，支持多 Tab 批量打开、按项目 Shell 配置启动
- 修改 `src/lib/externalTerminal.ts` — 前端 `openWindowsTerminal` 接口对接后端 command

### 日志系统
- 新增 `src-tauri/src/commands/logging.rs` — `set_debug_logging` command，支持运行时切换日志级别
- 新增 `src/lib/logger.ts` — 前端日志桥接，`attachConsole` 接收 Rust 日志，`logInfo`/`logWarn`/`logError` 显式记录

### Bug 修复
- **[High]** `lib.rs` — 日志时区从 UTC 改为本地时区（`TimezoneStrategy::UseLocal`）
- **[High]** `shell.rs` — 外部终端标题被 Shell 覆盖，添加 `--suppressApplicationTitle` 参数
- **[High]** `XTermTerminal.tsx` — 终端内 Ctrl+V 粘贴无效，添加剪贴板读取并写入 PTY
- **[High]** `logger.ts` — `wrapConsole` + `attachConsole` + Webview 日志目标形成递归死循环，移除 `wrapConsole` 修复

## [V0.0.2] - 2026-03-13

### 功能扩展

#### 2.1 命令历史记录与搜索
- 新增 `src/stores/commandHistoryStore.ts` — 命令历史 Zustand store，SQLite 持久化，最大 1000 条 FIFO 清理
- 新增 `src/components/CommandHistoryPanel.tsx` — 终端 Tab 栏命令历史下拉面板，支持搜索和一键重放
- 修改 `src/components/XTermTerminal.tsx` — 添加 `inputBuffer` 追踪键入，Enter 时自动记录命令
- 修改 `src/components/TerminalTabs.tsx` — 集成 CommandHistoryPanel 按钮
- 修改 `src/lib/types.ts` — 新增 `CommandHistoryEntry` 接口
- SQLite migration v4：`command_history` 表 + 索引（project_id、executed_at）
- 自动去重：同项目连续相同命令不重复记录

#### 2.2 拖拽排序
- 新增依赖 `@dnd-kit/core`、`@dnd-kit/sortable`、`@dnd-kit/utilities`
- 修改 `src/components/Sidebar.tsx` — 集成 dnd-kit，`TreeNodeItem` 使用 `useSortable` hook
- 支持根级和分组内拖拽排序，排序结果持久化到 SQLite
- 修改 `src/stores/projectStore.ts` — 新增 `reorderItems()` 方法

#### 2.3 空状态引导
- 修改 `src/components/Sidebar.tsx` — 无项目时显示欢迎信息、快速添加按钮和使用提示

#### 2.4 项目健康检查
- 新增 `src-tauri/src/commands/fs.rs` — `check_paths_exist` Tauri command，批量验证路径有效性
- 修改 `src-tauri/src/commands/mod.rs` — 注册 `fs` 模块
- 修改 `src-tauri/src/lib.rs` — 注册 `check_paths_exist` handler
- 修改 `src/stores/projectStore.ts` — `fetchAll()` 调用路径验证，维护 `projectHealth` 状态
- 修改 `src/components/Sidebar.tsx` — 路径无效时项目节点显示警告三角图标

#### 2.5 多 Shell 支持
- SQLite migration v5：`projects` 表新增 `shell` 列（默认 `powershell`）
- 修改 `src-tauri/src/pty/manager.rs` — 新增 `resolve_shell()` 支持 powershell/cmd/pwsh/wsl/bash
- 修改 `src-tauri/src/commands/terminal.rs` — `pty_create` 新增 `shell` 参数
- 修改 `src/stores/terminalStore.ts` — `createSession` 传递 shell 参数
- 修改 `src/components/ConfigModal.tsx` — 新增 Shell 下拉选择器
- 修改 `src/lib/types.ts` — Project 接口新增 `shell` 字段，新增 `SHELL_OPTIONS` 常量
- 修改 `src/lib/externalTerminal.ts` — 支持按项目配置启动不同 Shell 的外部终端

### Bug 修复
- **[High]** `externalTerminal.ts` — 外部终端硬编码 powershell，改为根据项目 shell 配置动态选择
- **[Medium]** `Sidebar.tsx` — "外部 PowerShell" 标签改为 "外部终端"，匹配多 Shell 支持

### 其他变更
- 替换应用图标为 folder+shell 风格图标（512x512 PNG → `npx tauri icon` 生成全尺寸）

### 设置系统

#### 2.1 集中设置入口
- 新增 `src/components/SettingsModal.tsx` — 四 Tab 设置弹窗（通用 / 终端主题 / 快捷键 / 命令模板）
- 修改 `src/components/Sidebar.tsx` — Footer 添加齿轮按钮打开设置弹窗

#### 2.2 终端主题预设注册表
- 重写 `src/lib/terminalThemes.ts` — 扩展为 10 套预设配色（Tokyo Night Dark/Light、Dracula、Monokai、Nord、Solarized Dark/Light、One Dark、GitHub Dark/Light）
- 修改 `src/stores/settingsStore.ts` — 新增 `terminalThemeName` 字段，支持 `"auto"`（跟随应用主题）或按 ID 指定
- 修改 `src/components/XTermTerminal.tsx` — 新增 `terminalThemeName` prop，按名称获取主题
- 修改 `src/components/TerminalTabs.tsx` — 从 store 读取 `terminalThemeName` 传递

#### 2.3 快捷键可配置
- 修改 `src/stores/settingsStore.ts` — 新增 `keyboardShortcuts` 字段（`ShortcutAction` → 组合键映射）
- 重写 `src/hooks/useKeyboardShortcuts.ts` — 从 store 读取快捷键替代硬编码，导出 `eventToCombo` 工具函数
- 设置弹窗快捷键 Tab 支持录制模式修改快捷键、恢复默认

#### 2.4 命令模板管理增强
- 设置弹窗命令模板 Tab 支持完整的增删改操作、行内编辑

### Bug 修复
- **[High]** `TerminalTabs.tsx` — 将 New/Templates 按钮移出 `overflow-x-auto` 滚动容器，修复下拉面板被裁剪导致 Templates 按钮"无法点击"的问题，同时保证按钮在标签过多时不会被挤走

### 功能扩展

#### 1.1 命令模板系统
- 新增 `src/stores/templateStore.ts` — 命令模板 Zustand store，支持 SQLite CRUD
- 新增 `src/components/CommandTemplatePanel.tsx` — 终端 Tab 栏内的命令模板下拉面板
- 修改 `src/lib/types.ts` — 新增 `CommandTemplate`、`CreateTemplateInput`、`UpdateTemplateInput` 类型定义
- 支持变量替换：`${projectPath}`、`${projectName}`
- 模板区分全局与项目级，按当前活跃项目自动筛选

#### 1.2 终端主题跟随应用主题
- 新增 `src/lib/terminalThemes.ts` — 提供 dark/light 两套终端配色（Tokyo Night 风格）
- 修改 `src/components/XTermTerminal.tsx` — 新增 `resolvedTheme` prop，主题切换时仅更新颜色不重建终端实例
- 修改 `src/components/TerminalTabs.tsx` — 透传 `resolvedTheme` 至 XTermTerminal

#### 1.3 基础键盘快捷键
- 新增 `src/hooks/useKeyboardShortcuts.ts` — 全局键盘快捷键
  - `Ctrl+Shift+T` 新建终端
  - `Ctrl+W` 关闭当前终端
  - `Ctrl+Tab` / `Ctrl+Shift+Tab` 切换终端标签
- 修改 `src/App.tsx` — 注册 `useKeyboardShortcuts()` hook

#### 1.4 项目/终端状态指示器
- 修改 `src-tauri/src/pty/manager.rs` — 新增 `PtyProcessStatus` 结构体，reader 线程退出时上报进程状态（running/exited/error）
- 修改 `src-tauri/src/commands/terminal.rs` — 新增 `pty_status` command
- 修改 `src-tauri/src/lib.rs` — 注册 `pty_status` handler
- 修改 `src/stores/terminalStore.ts` — 新增 `SessionStatus` 类型，监听 `pty-status-{sessionId}` 事件
- 修改 `src/components/TerminalTabs.tsx` — Tab 标签前显示状态圆点（绿/橙/红）
- 修改 `src/components/Sidebar.tsx` — 项目节点显示聚合状态指示器，使用 `useCallback` 优化

### 审计修复
- **[Critical]** `XTermTerminal.tsx` — 从初始化 `useEffect` 依赖数组移除 `resolvedTheme`，防止主题切换时销毁终端缓冲区
- **[High]** `manager.rs` — `try_wait()` 的 `Err(_)` 分支映射为 `"error"` 而非 `"exited"`
- **[Medium]** `TerminalTabs.tsx` / `Sidebar.tsx` — 状态指示点添加 `role="status"` 和 `aria-label` 无障碍属性
- **[Medium]** `Sidebar.tsx` — `getProjectStatus` 改用 `useCallback` 稳定引用，状态回退使用 `?? "running"`
