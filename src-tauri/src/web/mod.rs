//! Web 模式（dsh web 同款）：axum HTTP/WebSocket 服务。
//! 桌面模式走 Tauri IPC 不受影响；浏览器/手机通过 HTTP + WebSocket 操作同一套
//! PtyManager 与 SQLite。认证采用「登录页 + cookie」方案（用户选定）。

pub mod server;
pub mod rest;
