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

#[derive(Clone)]
pub struct PtyManager {
    sessions: Arc<Mutex<HashMap<String, PtySession>>>,
    statuses: Arc<Mutex<HashMap<String, PtyProcessStatus>>>,
    /// PTY 输出订阅者（Web 模式 WebSocket 连接）。每个 session_id 对应一组 sender，
    /// 读线程把输出同时推给 Tauri 事件（桌面）和这些订阅者（Web）。
    subscribers: Arc<Mutex<HashMap<String, Vec<mpsc::UnboundedSender<String>>>>>,
}

impl PtyManager {
    pub fn new() -> Self {
        Self {
            sessions: Arc::new(Mutex::new(HashMap::new())),
            statuses: Arc::new(Mutex::new(HashMap::new())),
            subscribers: Arc::new(Mutex::new(HashMap::new())),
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
        app_handle: AppHandle,
    ) -> Result<(), String> {
        let env_count = env_vars.as_ref().map(|vars| vars.len()).unwrap_or(0);
        info!(
            "pty session create: id={}, shell={:?}, cwd={:?}, env_vars={}",
            session_id, shell, cwd, env_count
        );
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows: 24,
                cols: 80,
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
        let child_for_thread = child.clone();
        let session_id_owned = session_id.to_string();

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
        info!("pty session ready: id={}", session_id);
        Ok(())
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
        Ok(())
    }

    pub fn status_all(&self) -> HashMap<String, PtyProcessStatus> {
        self.statuses.lock().unwrap().clone()
    }
}
