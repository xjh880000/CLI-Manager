use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::sync::mpsc;
use log::{debug, error, info};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;

pub struct PtySession {
    writer: Box<dyn Write + Send>,
    master: Box<dyn MasterPty + Send>,
    child: Arc<Mutex<Box<dyn portable_pty::Child + Send + Sync>>>,
}

#[derive(Clone, Serialize)]
pub struct PtyProcessStatus {
    pub status: String,
    pub exit_code: Option<i32>,
}

/// 会话生命周期事件（跨端广播：桌面 Tauri 事件 + Web /ws/sessions）。
/// 这类事件频率极低（建/关/状态变化），与高频输出流分开，保证广播不卡。
#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum PtySessionEvent {
    Created {
        session_id: String,
        cwd: Option<String>,
        shell: Option<String>,
        env_vars: Option<HashMap<String, String>>,
        /// 是否底部终端面板会话（VS Code 风格 panel），两端同步时决定注入主栏还是底部面板
        panel: bool,
        /// 启动命令（如 "claude --resume <id>"）：另一端据此知道「这个终端已经打开了哪条会话」，
        /// 点侧边栏那条会话时直接切过去，而不是再开一个 PTY 跑 --resume（两个进程抢同一份
        /// transcript 会互相打断）。
        #[serde(default)]
        startup_cmd: Option<String>,
        /// 创建者：另一端据此判断自己能不能改这个终端的宽度。
        #[serde(default)]
        owner: String,
        /// 出生尺寸：另一端（follower）据此把 xterm 调成同样的列数，不会一上来就错列。
        #[serde(default)]
        size: Option<(u16, u16)>,
    },
    Closed {
        session_id: String,
    },
    Status {
        session_id: String,
        status: String,
        exit_code: Option<i32>,
    },
    /// 终端尺寸变化广播：任一端改了宽度，所有端把画面调成同样的列数。
    /// ⚠️ 没有这个，两端列数不一致 → 一端折行、一端不折行 → 满屏叠字（2026-10-28 实测）。
    Resized {
        session_id: String,
        cols: u16,
        rows: u16,
    },
    /// 尺寸控制权转移（接管）：另一端收到后立刻改成「照抄尺寸」模式，
    /// 否则它还以为自己是 owner，会继续按自己屏幕改宽度（被后端 409 拒掉）。
    #[serde(rename = "owner-changed")]
    OwnerChanged {
        session_id: String,
        owner: String,
    },
}

/// 活跃会话元数据（供 web 端重新发现已有会话 / list 接口）。
#[derive(Clone, Serialize)]
pub struct SessionMeta {
    pub session_id: String,
    pub cwd: Option<String>,
    pub shell: Option<String>,
    pub env_vars: Option<HashMap<String, String>>,
    pub panel: bool,
    /// 启动命令（如 "claude --resume <id>"）：记录下来是为了让另一端知道
    /// 「这个终端已经打开了哪条历史会话」→ 点侧边栏那条会话时直接切过去，
    /// 而不是再开一个 PTY 跑一遍 --resume（两个进程抢同一个 transcript → 互相打断）。
    #[serde(default)]
    pub startup_cmd: Option<String>,
    /// 当前 PTY 尺寸（cols/rows）：所有端共享同一份 —— 谁改宽度都写进这里，
    /// 其它端据此知道"进程现在有多宽"。
    #[serde(default)]
    pub size: Option<(u16, u16)>,
    /// 创建者（"desktop" | "web"）：决定谁有权改这个 PTY 的尺寸。
    /// ⚠️ 终端进程只有一个宽度，网页端把桌面终端改成手机宽度 → 桌面 Claude Code
    /// 立刻按窄列重画，而桌面画面还按宽列渲染 → 满屏叠字且永不自愈（2026-10-28 实测）。
    /// 所以：只有创建者能改尺寸，另一端只能照抄尺寸。
    pub owner: String,
}

#[derive(Clone)]
pub struct PtyManager {
    sessions: Arc<Mutex<HashMap<String, PtySession>>>,
    statuses: Arc<Mutex<HashMap<String, PtyProcessStatus>>>,
    /// PTY 输出订阅者（Web 模式 WebSocket 连接）。每个 session_id 对应一组 sender，
    /// 读线程把输出同时推给 Tauri 事件（桌面）和这些订阅者（Web）。
    subscribers: Arc<Mutex<HashMap<String, Vec<mpsc::UnboundedSender<String>>>>>,
    /// 会话生命周期广播订阅者（Web /ws/sessions）。所有客户端共享同一事件流。
    broadcast_subs: Arc<Mutex<Vec<mpsc::UnboundedSender<String>>>>,
    /// Tauri AppHandle：broadcast_event 时同时 emit 桌面事件（桌面端也在前端监听）。
    app_handle: Arc<Mutex<Option<AppHandle>>>,
    /// 会话元数据（cwd/shell/env_vars），供 list 接口重新发现活跃会话。
    session_meta: Arc<Mutex<HashMap<String, SessionMeta>>>,
    /// 输出回放缓冲（每会话最近 ~512KB 原始输出字节）：web 端 WS 连接/重连时先整段
    /// 回放再接实时流 —— 解决"刷新页面/断线后终端空白卡半中央"（此前错过的输出永远补不回来）。
    histories: Arc<Mutex<HashMap<String, Arc<Mutex<Vec<u8>>>>>>,
    /// 各会话的创建者（"desktop" | "web"）：决定谁有权改这个 PTY 的尺寸。
    owners: Arc<Mutex<HashMap<String, String>>>,
    /// 各会话当前的 PTY 尺寸（cols/rows）：镜像端据此按主人的尺寸渲染，
    /// 避免自己 fit 出手机窄列把内容折行成乱码（DSH 式「各端各渲染」在这里做不到，
    /// 因为 PTY 只有一个宽度，镜像端只能照抄主人的尺寸）。
    sizes: Arc<Mutex<HashMap<String, (u16, u16)>>>,
}

impl PtyManager {
    pub fn new() -> Self {
        Self {
            sessions: Arc::new(Mutex::new(HashMap::new())),
            statuses: Arc::new(Mutex::new(HashMap::new())),
            subscribers: Arc::new(Mutex::new(HashMap::new())),
            broadcast_subs: Arc::new(Mutex::new(Vec::new())),
            app_handle: Arc::new(Mutex::new(None)),
            session_meta: Arc::new(Mutex::new(HashMap::new())),
            histories: Arc::new(Mutex::new(HashMap::new())),
            owners: Arc::new(Mutex::new(HashMap::new())),
            sizes: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// 取会话的输出回放缓冲快照。WS 连接建立时先整段发给客户端再进入实时转发，
    /// 订阅发生在快照之前，快照之后的新输出已在 channel 排队 —— 无缝衔接、无重叠。
    pub fn get_history(&self, session_id: &str) -> Option<Vec<u8>> {
        let map = self.histories.lock().unwrap();
        let buf = map.get(session_id)?;
        let data = buf.lock().unwrap().clone();
        drop(map);
        Some(data)
    }

    /// 返回所有活跃会话的元数据（供 web 端重新发现 exe 已开的终端）。
    /// 按 status 过滤：session_meta 可能在进程退出后残留，只返回仍在 running 的。
    pub fn list_sessions(&self) -> Vec<SessionMeta> {
        let statuses = self.statuses.lock().unwrap();
        let metas = self.session_meta.lock().unwrap();
        let sizes = self.sizes.lock().unwrap();
        metas
            .iter()
            .filter(|(id, _)| {
                statuses
                    .get(*id)
                    .map(|s| s.status == "running")
                    .unwrap_or(false)
            })
            .map(|(id, m)| {
                let mut meta = m.clone();
                meta.size = sizes.get(id).copied();
                meta
            })
            .collect()
    }

    /// 注入 Tauri AppHandle（lib.rs setup 里调用），用于广播桌面事件。
    pub fn set_app_handle(&self, app: AppHandle) {
        *self.app_handle.lock().unwrap() = Some(app);
    }

    /// 订阅全局会话生命周期事件流（Web /ws/sessions）。返回 JSON 消息
    /// （PtySessionEvent 序列化），事件类型：created / closed / status。
    pub fn subscribe_sessions(&self) -> mpsc::UnboundedReceiver<String> {
        let (tx, rx) = mpsc::unbounded_channel::<String>();
        self.broadcast_subs.lock().unwrap().push(tx);
        rx
    }

    /// 广播会话生命周期事件：推给所有 Web 订阅者 + emit Tauri 桌面事件。
    /// 空 receiver 自动关闭的 sender 在发送时忽略，避免阻塞；订阅者断开时 retain 清理。
    pub fn broadcast_event(&self, ev: PtySessionEvent) {
        let json = serde_json::to_string(&ev).unwrap_or_default();
        if let Ok(mut subs) = self.broadcast_subs.lock() {
            subs.retain(|tx| tx.send(json.clone()).is_ok());
        }
        if let Ok(handle) = self.app_handle.lock() {
            if let Some(h) = handle.as_ref() {
                let _ = h.emit("pty-session-event", ev);
            }
        }
    }

    /// 订阅某个 PTY 会话的流（Web 模式）。返回 receiver，连接方从中读取 JSON 消息：
    /// `{"type":"output","data":"<base64>"}` 或 `{"type":"status","status":...,"exit_code":...}`。
    /// 会话不存在或已退出时返回 None。
    pub fn subscribe_output(&self, session_id: &str) -> Option<mpsc::UnboundedReceiver<String>> {
        let mut subs = self.subscribers.lock().unwrap();
        let list = subs.entry(session_id.to_string()).or_default();
        let (tx, rx) = mpsc::unbounded_channel::<String>();
        list.push(tx);
        Some(rx)
    }

    fn resolve_shell(shell: &str) -> (&'static str, Option<&'static str>) {
        match shell {
            "cmd" => ("cmd.exe", Some("/Q")),
            "pwsh" => ("pwsh.exe", Some("-NoLogo")),
            "wsl" => ("wsl.exe", None),
            "bash" => ("bash.exe", None),
            _ => ("powershell.exe", Some("-NoLogo")),
        }
    }

    pub fn create(
        &self,
        session_id: &str,
        cwd: Option<&str>,
        env_vars: Option<HashMap<String, String>>,
        shell: Option<&str>,
        panel: bool,
        initial_cols: Option<u16>,
        initial_rows: Option<u16>,
        startup_cmd: Option<&str>,
        owner: &str,
        app_handle: AppHandle,
    ) -> Result<(), String> {
        let env_count = env_vars.as_ref().map(|vars| vars.len()).unwrap_or(0);
        info!(
            "pty session create: id={}, shell={:?}, cwd={:?}, env_vars={}",
            session_id, shell, cwd, env_count
        );
        // 广播 Created 前先 clone：cwd/shell 是借用，env_vars 稍后被消费。
        let broadcast_cwd = cwd.map(|s| s.to_string());
        let broadcast_shell = shell.map(|s| s.to_string());
        let broadcast_env_vars = env_vars.clone();
        let pty_system = native_pty_system();
        // 初始尺寸：前端传入"记忆的上次终端尺寸"，让 PTY 一出生就是正确大小 ——
        // 避免"创建(80x24) → PowerShell 画完提示符 → 前端 fit 再 resize"触发
        // ConPTY/PSReadLine 重绘，光标跳到第二行的问题。
        // 出生尺寸：同时记进 sizes（follower 端照抄用）
        let initial_size = (
            initial_cols.unwrap_or(80).clamp(8, 1000),
            initial_rows.unwrap_or(24).clamp(2, 300),
        );
        let pair = pty_system
            .openpty(PtySize {
                rows: initial_size.1,
                cols: initial_size.0,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| {
                error!("pty openpty failed: id={}, error={}", session_id, e);
                e.to_string()
            })?;

        let (exe, arg) = Self::resolve_shell(shell.unwrap_or("powershell"));
        let mut cmd = CommandBuilder::new(exe);
        if let Some(a) = arg {
            cmd.arg(a);
        }

        // 清除 Claude Code 子会话标记：CLI-Manager 可能运行在 Claude Code 环境里，
        // PTY 会继承 CLAUDE_CODE_CHILD_SESSION 环境变量，导致在其中启动 `claude` 时
        // 被识别为子会话、关闭 transcript saving（无法保存会话记录）。这里显式移除。
        cmd.env_remove("CLAUDE_CODE_CHILD_SESSION");

        if let Some(dir) = cwd {
            cmd.cwd(dir);
        }
        if let Some(vars) = env_vars {
            for (k, v) in vars {
                cmd.env(k, v);
            }
        }

        let child = pair.slave.spawn_command(cmd).map_err(|e| {
            error!(
                "pty spawn failed: id={}, exe={}, error={}",
                session_id, exe, e
            );
            e.to_string()
        })?;
        drop(pair.slave);

        let writer = pair.master.take_writer().map_err(|e| {
            error!("pty take_writer failed: id={}, error={}", session_id, e);
            e.to_string()
        })?;
        let mut reader = pair.master.try_clone_reader().map_err(|e| {
            error!("pty clone_reader failed: id={}, error={}", session_id, e);
            e.to_string()
        })?;

        let child = Arc::new(Mutex::new(child));
        let output_event = format!("pty-output-{session_id}");
        let status_event = format!("pty-status-{session_id}");
        let status_map = self.statuses.clone();
        let subscribers_map = self.subscribers.clone();
        // 回放缓冲：本会话从出生开始的全部输出（读线程持续 append，超 512KB 裁掉最旧）
        let history_buf = Arc::new(Mutex::new(Vec::<u8>::with_capacity(64 * 1024)));
        self.histories
            .lock()
            .unwrap()
            .insert(session_id.to_string(), history_buf.clone());
        let child_for_thread = child.clone();
        let session_id_owned = session_id.to_string();
        // 读线程退出时广播 Status 生命周期事件（含退出码）。PtyManager 是 Clone（字段全 Arc），便宜。
        let manager_for_thread = self.clone();

        // Windows ConPTY 的输出端使用无名管道（portable-pty 内部 Pipe::new()），
        // 子进程自然退出（如输入 exit）后 conhost 不会关闭写端，reader.read() 永远等不到 EOF，
        // 导致状态卡在 running。这里启动一个 watchdog 线程轮询 try_wait()：
        // 一旦检测到进程退出，主动把 session 从 map 移除（drop master → ClosePseudoConsole，
        // conhost 关闭输出写端 → 读线程阻塞的 read 返回 0/错误 → 走正常退出处理流程）。
        let sessions_map = self.sessions.clone();
        let child_for_watch = child.clone();
        let session_id_for_watch = session_id.to_string();
        std::thread::spawn(move || {
            loop {
                let exited = match child_for_watch.lock().unwrap().try_wait() {
                    Ok(Some(_)) => true,
                    _ => false,
                };
                if exited {
                    break;
                }
                std::thread::sleep(Duration::from_millis(500));
            }
            if let Ok(mut sessions) = sessions_map.lock() {
                sessions.remove(&session_id_for_watch);
            }
            info!(
                "pty watchdog: process exited, removed session: id={}",
                session_id_for_watch
            );
        });

        self.statuses.lock().unwrap().insert(
            session_id.to_string(),
            PtyProcessStatus {
                status: "running".to_string(),
                exit_code: None,
            },
        );

        std::thread::spawn(move || {
            // 16KB 读块：高输出时（如 git log 大输出）WS/事件消息数比 4KB 少 4 倍，
            // 前端已按 rAF 合并写入，块大反而减少主线程解码/解析次数，实时性不变（read 阻塞等待数据）。
            let mut buf = [0u8; 16384];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        // 回放缓冲：append 并裁剪到 512KB（保留最新，供 WS 重连时整段回放）
                        if let Ok(mut h) = history_buf.lock() {
                            h.extend_from_slice(&buf[..n]);
                            if h.len() > 512 * 1024 {
                                let drop = h.len() - 512 * 1024;
                                h.drain(..drop);
                            }
                        }
                        // Base64 encode raw bytes to preserve all control characters (including ESC)
                        let encoded = STANDARD.encode(&buf[..n]);
                        let _ = app_handle.emit(&output_event, encoded.clone());
                        // 同时推给 Web 模式订阅者（WebSocket，JSON 协议）。
                        // 空 receiver 自动关闭的 sender 在发送时直接忽略，避免写阻塞。
                        let msg = serde_json::json!({ "type": "output", "data": encoded }).to_string();
                        if let Ok(mut subs) = subscribers_map.lock() {
                            if let Some(list) = subs.get_mut(&session_id_owned) {
                                list.retain(|tx| tx.send(msg.clone()).is_ok());
                            }
                        }
                    }
                    Err(_) => break,
                }
            }

            // Process exited — check exit status
            let new_status = match child_for_thread.lock().unwrap().try_wait() {
                Ok(Some(exit)) => PtyProcessStatus {
                    status: "exited".to_string(),
                    exit_code: Some(exit.exit_code() as i32),
                },
                Ok(None) => PtyProcessStatus {
                    status: "exited".to_string(),
                    exit_code: None,
                },
                Err(_) => PtyProcessStatus {
                    status: "error".to_string(),
                    exit_code: None,
                },
            };
            info!(
                "pty session exited: id={}, status={}, exit_code={:?}",
                session_id_owned, new_status.status, new_status.exit_code
            );

            if let Ok(mut statuses) = status_map.lock() {
                if let Some(entry) = statuses.get_mut(&session_id_owned) {
                    *entry = new_status.clone();
                }
            }

            // 通知 Web 订阅者会话结束（含退出码），然后清掉订阅者，
            // 让 WebSocket 能收到结束消息并正常关闭。
            let status_msg = serde_json::json!({
                "type": "status",
                "status": new_status.status,
                "exit_code": new_status.exit_code,
            })
            .to_string();
            if let Ok(mut subs) = subscribers_map.lock() {
                if let Some(list) = subs.get_mut(&session_id_owned) {
                    list.retain(|tx| tx.send(status_msg.clone()).is_ok());
                }
                subs.remove(&session_id_owned);
            }
            // 会话已退出：回放缓冲一并清理（终端没了，历史无意义）
            manager_for_thread.histories.lock().unwrap().remove(&session_id_owned);

            // 广播生命周期 Status 事件（跨端：桌面 emit + Web /ws/sessions）。
            // 注意在 emit 之前广播：broadcast 用 clone，emit 消费 new_status。
            manager_for_thread.broadcast_event(PtySessionEvent::Status {
                session_id: session_id_owned.clone(),
                status: new_status.status.clone(),
                exit_code: new_status.exit_code,
            });
            // 清理已退出会话的元数据（list_sessions 靠 status 过滤，但避免残留累积）
            manager_for_thread.session_meta.lock().unwrap().remove(&session_id_owned);
            let _ = app_handle.emit(&status_event, new_status);
        });

        let session = PtySession {
            writer,
            master: pair.master,
            child,
        };
        self.sessions
            .lock()
            .unwrap()
            .insert(session_id.to_string(), session);
        // 存元数据供 list_sessions 重新发现（web 刷新后能看到活跃会话）
        self.session_meta.lock().unwrap().insert(
            session_id.to_string(),
            SessionMeta {
                session_id: session_id.to_string(),
                cwd: broadcast_cwd.clone(),
                shell: broadcast_shell.clone(),
                env_vars: broadcast_env_vars.clone(),
                panel,
                startup_cmd: startup_cmd.map(|s| s.to_string()),
                owner: owner.to_string(),
                size: Some(initial_size),
            },
        );
        self.owners
            .lock()
            .unwrap()
            .insert(session_id.to_string(), owner.to_string());
        // 出生尺寸也记进 sizes：follower 端（另一端）据此把 xterm 调成同样的列数，
        // 不用等第一次 resize 才知道进程有多宽。
        self.sizes
            .lock()
            .unwrap()
            .insert(session_id.to_string(), initial_size);
        info!("pty session ready: id={}, owner={}", session_id, owner);
        self.broadcast_event(PtySessionEvent::Created {
            session_id: session_id.to_string(),
            cwd: broadcast_cwd,
            shell: broadcast_shell,
            env_vars: broadcast_env_vars,
            panel,
            startup_cmd: startup_cmd.map(|s| s.to_string()),
            owner: owner.to_string(),
            size: Some(initial_size),
        });
        Ok(())
    }

    /// 取某会话的创建者（谁有权改它的尺寸）。
    pub fn owner_of(&self, session_id: &str) -> String {
        self.owners
            .lock()
            .unwrap()
            .get(session_id)
            .cloned()
            .unwrap_or_else(|| "desktop".to_string())
    }

    /// 按请求方身份调整尺寸：只有创建者能改。
    /// ⚠️ 非创建者改尺寸 = 把别人正在用的终端拉窄 → 对方画面立刻叠字错乱。
    /// 另一端应该做的是"照抄当前尺寸"，而不是改。
    pub fn resize_by(
        &self,
        session_id: &str,
        cols: u16,
        rows: u16,
        requester: &str,
    ) -> Result<(), String> {
        let owner = self.owner_of(session_id);
        if owner != requester {
            return Err(format!(
                "session {session_id} is owned by {owner}; {requester} must follow its size"
            ));
        }
        self.resize(session_id, cols, rows)
    }

    /// 接管终端（把尺寸控制权转给 requester）。
    /// 手机上确实需要按自己屏幕改宽度时用这个 —— 接管后桌面端会收到尺寸广播，
    /// 两端同步成同一个列数，不会再出现"一端窄一端宽"的错乱。
    pub fn take_over(&self, session_id: &str, requester: &str) -> bool {
        if !self.sessions.lock().unwrap().contains_key(session_id) {
            return false;
        }
        self.owners
            .lock()
            .unwrap()
            .insert(session_id.to_string(), requester.to_string());
        info!("pty owner changed: id={}, owner={}", session_id, requester);
        self.broadcast_event(PtySessionEvent::OwnerChanged {
            session_id: session_id.to_string(),
            owner: requester.to_string(),
        });
        true
    }

    pub fn write(&self, session_id: &str, data: &str) -> Result<(), String> {
        let mut sessions = self.sessions.lock().unwrap();
        let session = sessions
            .get_mut(session_id)
            .ok_or_else(|| {
                let msg = format!("Session {session_id} not found");
                error!("pty write failed: {}", msg);
                msg
            })?;
        session
            .writer
            .write_all(data.as_bytes())
            .map_err(|e| {
                error!("pty write failed: session_id={}, error={}", session_id, e);
                e.to_string()
            })?;
        session.writer.flush().map_err(|e| {
            error!("pty flush failed: session_id={}, error={}", session_id, e);
            e.to_string()
        })?;
        Ok(())
    }

    pub fn resize(&self, session_id: &str, cols: u16, rows: u16) -> Result<(), String> {
        // 极端值保护：FitAddon 在不可见容器上会算出 cols=2，写入 PTY 会破坏终端排版
        // （如 Claude Code 按 2 列排版 -> 每词一行）。clamp 到合理范围作为兜底。
        let cols = cols.clamp(8, 1000);
        let rows = rows.clamp(2, 300);
        // 记录当前尺寸并广播：所有端（桌面/网页）据此把画面调成同样的列数。
        // ⚠️ 这是多端共享同一个 PTY 的关键（2026-10-28）：
        // 终端进程只有一个宽度，谁改宽度进程就按谁的重画。若另一端画面还按旧列数渲染，
        // 就会满屏叠字错乱（网页端 38 列 vs 桌面 120 列）。所以尺寸必须"全局共享 + 广播"。
        self.sizes
            .lock()
            .unwrap()
            .insert(session_id.to_string(), (cols, rows));
        self.broadcast_event(PtySessionEvent::Resized {
            session_id: session_id.to_string(),
            cols,
            rows,
        });
        let sessions = self.sessions.lock().unwrap();
        let session = sessions
            .get(session_id)
            .ok_or_else(|| {
                let msg = format!("Session {session_id} not found");
                error!("pty resize failed: {}", msg);
                msg
            })?;
        debug!(
            "pty resize: session_id={}, cols={}, rows={}",
            session_id, cols, rows
        );
        session
            .master
            .resize(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| {
                error!("pty resize failed: session_id={}, error={}", session_id, e);
                e.to_string()
            })
    }

    pub fn close(&self, session_id: &str) -> Result<(), String> {
        let session = {
            let mut sessions = self.sessions.lock().unwrap();
            sessions.remove(session_id)
        };
        if let Some(session) = session {
            let _ = session.child.lock().unwrap().kill();
            info!("pty session killed: id={}", session_id);
        } else {
            debug!("pty close requested for missing session: id={}", session_id);
        }
        self.statuses.lock().unwrap().remove(session_id);
        self.subscribers.lock().unwrap().remove(session_id);
        self.session_meta.lock().unwrap().remove(session_id);
        // owner/size 一并清理：避免长时间运行后 map 里堆积已死会话
        self.owners.lock().unwrap().remove(session_id);
        self.sizes.lock().unwrap().remove(session_id);
        // 广播 Closed 生命周期事件（跨端：桌面 emit + Web /ws/sessions）
        self.broadcast_event(PtySessionEvent::Closed {
            session_id: session_id.to_string(),
        });
        Ok(())
    }

    pub fn status_all(&self) -> HashMap<String, PtyProcessStatus> {
        self.statuses.lock().unwrap().clone()
    }
}
