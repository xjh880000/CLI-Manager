//! axum Web 服务：密码认证 / 项目只读 / PTY 终端 REST + WebSocket / 前端静态文件。
//! 端口固定 17999（用户选定）；默认绑 127.0.0.1，`CLI_MANAGER_WEB_HOST=0.0.0.0` 开启局域网。
//! 访问密码：`CLI_MANAGER_WEB_PASSWORD` 环境变量，默认 `weilai14`（dsh 同款）。

use crate::pty::manager::PtyManager;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use axum::{
    extract::{Path, Query, State, WebSocketUpgrade},
    http::{header, HeaderMap, StatusCode, Uri},
    response::{Html, IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use log::{error, info, warn};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Arc;
use tower_http::compression::CompressionLayer;
use tower_http::cors::CorsLayer;

/// Web 服务共享状态。PtyManager 与桌面模式是同一实例。
/// 访问密码固定为 `CLI_MANAGER_WEB_PASSWORD` 环境变量，未设置时默认 `weilai14`（dsh 同款）。
#[derive(Clone)]
pub struct WebState {
    pub pty: PtyManager,
    pub password: Arc<String>,
    pub db_path: Arc<String>,
    pub dist_dir: Arc<String>,
    pub app_handle: tauri::AppHandle,
}

#[derive(Deserialize)]
pub struct CreateBody {
    cwd: Option<String>,
    env_vars: Option<HashMap<String, String>>,
    shell: Option<String>,
    panel: Option<bool>,
    /// 初始终端尺寸（可选）：让 PTY 一出生就是正确大小，避免创建后 resize 触发重绘
    cols: Option<u16>,
    rows: Option<u16>,
    /// 启动命令（如 "claude --resume <id>"）：记录下来，另一端点同一条会话时直接切过去，
    /// 而不是再开一个进程跑 --resume（两个进程抢同一份对话文件 → 互相打断）。
    startup_cmd: Option<String>,
}

#[derive(Deserialize)]
pub struct WriteBody {
    session_id: String,
    data: String,
}

#[derive(Deserialize)]
pub struct ResizeBody {
    session_id: String,
    cols: u16,
    rows: u16,
}

/// 接管/释放终端控制权。
#[derive(Deserialize)]
pub struct OwnerBody {
    session_id: String,
}

#[derive(Deserialize)]
pub struct CloseBody {
    session_id: String,
}

#[derive(Serialize)]
pub struct ProjectRow {
    id: String,
    name: String,
    path: String,
    cli_tool: String,
    shell: String,
    group_name: String,
    sort_order: i64,
    startup_cmd: String,
    env_vars: String,
    updated_at: String,
}

// ---------- 认证（固定密码，dsh 同款） ----------

pub(crate) fn is_authed(headers: &HeaderMap, query: Option<&Query<HashMap<String, String>>>, state: &WebState) -> bool {
    let expected = state.password.as_str();
    // 1) cookie：cli_manager_password=xxx
    if let Some(cookie) = headers
        .get(header::COOKIE)
        .and_then(|v| v.to_str().ok())
    {
        for part in cookie.split(';').map(|s| s.trim()) {
            if let Some(value) = part.strip_prefix("cli_manager_password=") {
                if value == expected {
                    return true;
                }
            }
        }
    }
    // 2) 查询参数：?password=xxx（WebSocket / curl 测试用）
    if let Some(q) = query {
        if let Some(t) = q.get("password") {
            if t == expected {
                return true;
            }
        }
    }
    false
}

#[derive(Deserialize)]
pub struct LoginBody {
    password: String,
}

/// POST /api/login：校验密码。正确 → 200，前端设置 cookie 后跳转；错误 → 401。
async fn login(State(state): State<WebState>, Json(body): Json<LoginBody>) -> Response {
    if body.password == state.password.as_str() {
        StatusCode::OK.into_response()
    } else {
        (StatusCode::UNAUTHORIZED, Json(serde_json::json!({"error": "密码错误"}))).into_response()
    }
}

// ---------- API：项目列表（Phase 1 只读） ----------

fn read_projects(db_path: &str) -> Result<Vec<ProjectRow>, String> {
    let conn = rusqlite::Connection::open(db_path).map_err(|e| format!("open db failed: {e}"))?;
    let mut stmt = conn
        .prepare(
            "SELECT id, name, path, cli_tool, shell, group_name, sort_order, startup_cmd, env_vars, updated_at
             FROM projects ORDER BY sort_order ASC, created_at ASC",
        )
        .map_err(|e| format!("prepare failed: {e}"))?;
    let rows = stmt
        .query_map([], |row| {
            Ok(ProjectRow {
                id: row.get(0)?,
                name: row.get(1)?,
                path: row.get(2)?,
                cli_tool: row.get(3)?,
                shell: row.get(4)?,
                group_name: row.get(5)?,
                sort_order: row.get(6)?,
                startup_cmd: row.get(7)?,
                env_vars: row.get(8)?,
                updated_at: row.get(9)?,
            })
        })
        .map_err(|e| format!("query failed: {e}"))?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| format!("row failed: {e}"))?);
    }
    Ok(out)
}

async fn list_projects(
    State(state): State<WebState>,
    headers: HeaderMap,
) -> Response {
    if !is_authed(&headers, None, &state) {
        return (StatusCode::UNAUTHORIZED, Json(serde_json::json!({"error": "unauthorized"}))).into_response();
    }
    match read_projects(state.db_path.as_str()) {
        Ok(list) => Json(list).into_response(),
        Err(e) => {
            error!("web /api/projects failed: {}", e);
            (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"error": e}))).into_response()
        }
    }
}

// ---------- API：PTY 终端 ----------

async fn create_terminal(
    State(state): State<WebState>,
    headers: HeaderMap,
    Json(body): Json<CreateBody>,
) -> Response {
    if !is_authed(&headers, None, &state) {
        return (StatusCode::UNAUTHORIZED, Json(serde_json::json!({"error": "unauthorized"}))).into_response();
    }
    let session_id = uuid::Uuid::new_v4().to_string();
    let app_handle = state.app_handle.clone();
    match state.pty.create(
        &session_id,
        body.cwd.as_deref(),
        body.env_vars,
        body.shell.as_deref(),
        body.panel.unwrap_or(false),
        body.cols,
        body.rows,
        body.startup_cmd.as_deref(),
        "web",
        app_handle,
    ) {
        Ok(()) => Json(serde_json::json!({ "session_id": session_id })).into_response(),
        Err(e) => {
            error!("web pty create failed: {}", e);
            (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"error": e}))).into_response()
        }
    }
}

async fn write_terminal(
    State(state): State<WebState>,
    headers: HeaderMap,
    Json(body): Json<WriteBody>,
) -> Response {
    if !is_authed(&headers, None, &state) {
        return (StatusCode::UNAUTHORIZED, Json(serde_json::json!({"error": "unauthorized"}))).into_response();
    }
    match state.pty.write(&body.session_id, &body.data) {
        Ok(()) => StatusCode::OK.into_response(),
        Err(e) => (StatusCode::NOT_FOUND, Json(serde_json::json!({"error": e}))).into_response(),
    }
}

async fn resize_terminal(
    State(state): State<WebState>,
    headers: HeaderMap,
    Json(body): Json<ResizeBody>,
) -> Response {
    if !is_authed(&headers, None, &state) {
        return (StatusCode::UNAUTHORIZED, Json(serde_json::json!({"error": "unauthorized"}))).into_response();
    }
    // ⚠️ 只有创建者能改尺寸：网页端把桌面终端改成手机宽度 → 桌面 Claude Code 立刻按
    // 窄列重画，而桌面画面还按宽列渲染 → 满屏叠字错乱且永不自愈（2026-10-28 实测）。
    // 非创建者会收到 409 + 错误信息，前端据此改成"照抄当前尺寸 + 视觉缩放"。
    match state.pty.resize_by(&body.session_id, body.cols, body.rows, "web") {
        Ok(()) => StatusCode::OK.into_response(),
        Err(e) => (StatusCode::CONFLICT, Json(serde_json::json!({"error": e}))).into_response(),
    }
}

async fn close_terminal(
    State(state): State<WebState>,
    headers: HeaderMap,
    Json(body): Json<CloseBody>,
) -> Response {
    if !is_authed(&headers, None, &state) {
        return (StatusCode::UNAUTHORIZED, Json(serde_json::json!({"error": "unauthorized"}))).into_response();
    }
    match state.pty.close(&body.session_id) {
        Ok(()) => StatusCode::OK.into_response(),
        Err(e) => (StatusCode::NOT_FOUND, Json(serde_json::json!({"error": e}))).into_response(),
    }
}

/// 接管终端（把尺寸控制权转给自己）。
/// 手机上确实需要按自己屏幕改宽度时用这个 —— 接管后桌面端会收到尺寸广播，
/// 两端同步成同一个列数，不会再出现"一端窄一端宽"的错乱。
async fn take_terminal_over(
    State(state): State<WebState>,
    headers: HeaderMap,
    Json(body): Json<OwnerBody>,
) -> Response {
    if !is_authed(&headers, None, &state) {
        return (StatusCode::UNAUTHORIZED, Json(serde_json::json!({"error": "unauthorized"}))).into_response();
    }
    if state.pty.take_over(&body.session_id, "web") {
        StatusCode::OK.into_response()
    } else {
        (StatusCode::NOT_FOUND, Json(serde_json::json!({"error": "session not found"}))).into_response()
    }
}

async fn terminal_status(State(state): State<WebState>, headers: HeaderMap) -> Response {
    if !is_authed(&headers, None, &state) {
        return (StatusCode::UNAUTHORIZED, Json(serde_json::json!({"error": "unauthorized"}))).into_response();
    }
    Json(state.pty.status_all()).into_response()
}

/// GET /api/terminal/sessions：返回所有活跃会话元数据（cwd/shell/env_vars）。
/// 供 web 端刷新后重新发现 exe 已开的终端（配合 /ws/sessions 增量广播做全量+增量同步）。
async fn terminal_sessions(State(state): State<WebState>, headers: HeaderMap) -> Response {
    if !is_authed(&headers, None, &state) {
        return (StatusCode::UNAUTHORIZED, Json(serde_json::json!({"error": "unauthorized"}))).into_response();
    }
    Json(state.pty.list_sessions()).into_response()
}

// ---------- WebSocket：PTY 输出流 ----------

async fn pty_ws(
    Path(session_id): Path<String>,
    State(state): State<WebState>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
    ws: WebSocketUpgrade,
) -> Response {
    // replay=0：客户端 WS 重连（xterm 里已有旧内容），不要再回放历史快照，
    // 否则整屏重复/乱码（手机锁屏恢复会频繁重连）。首次连接/刷新默认 replay=1。
    let replay = query.get("replay").map(|v| v != "0").unwrap_or(true);
    if !is_authed(&headers, Some(&Query(query)), &state) {
        return (StatusCode::UNAUTHORIZED, "unauthorized").into_response();
    }
    ws.on_upgrade(move |socket| handle_pty_ws(socket, session_id, state, replay))
}

async fn handle_pty_ws(
    mut socket: axum::extract::ws::WebSocket,
    session_id: String,
    state: WebState,
    replay: bool,
) {
    // 回放缓冲：先抓历史快照，再订阅实时流 —— 顺序不能反！
    // 若先订阅后快照，两步之间到达的输出会「既进快照又进实时队列」，重连时该段
    // 被写两遍 → 终端内容叠影错乱（实测踩坑）。先快照后订阅：快照只含过去、
    // 实时流只含未来；代价是两步间几毫秒的输出可能缺失，TUI 频繁全屏重绘会自愈。
    let history = state.pty.get_history(&session_id);
    // 订阅输出流；会话不存在直接断开。输出块为 base64 编码（与桌面事件一致）。
    let mut rx = match state.pty.subscribe_output(&session_id) {
        Some(rx) => rx,
        None => {
            let _ = socket
                .send(axum::extract::ws::Message::Text("ERROR:session-not-found".to_string()))
                .await;
            return;
        }
    };
    info!("web ws connected: session_id={}, replay={}", session_id, replay);
    if replay {
        if let Some(history) = history {
            if !history.is_empty() {
                let encoded = STANDARD.encode(&history);
                let msg = serde_json::json!({ "type": "output", "data": encoded }).to_string();
                if socket
                    .send(axum::extract::ws::Message::Text(msg))
                    .await
                    .is_err()
                {
                    return;
                }
            }
        }
    }
    loop {
        tokio::select! {
            // 输出流 → 推给客户端（现有逻辑）
            Some(chunk) = rx.recv() => {
                if socket.send(axum::extract::ws::Message::Text(chunk)).await.is_err() {
                    break;
                }
            }
            // 客户端消息 → 解析处理（双向：输入也走 WS，避免每次击键 HTTP POST 的延迟）
            recv_res = socket.recv() => {
                match recv_res {
                    Some(Ok(axum::extract::ws::Message::Text(text))) => {
                        if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&text) {
                            if parsed.get("type").and_then(|v| v.as_str()) == Some("write") {
                                if let Some(data) = parsed.get("data").and_then(|v| v.as_str()) {
                                    let _ = state.pty.write(&session_id, data);
                                }
                            }
                        }
                    }
                    Some(Ok(axum::extract::ws::Message::Close(_))) | Some(Err(_)) | None => break,
                    _ => {}
                }
            }
        }
    }
    let _ = socket.send(axum::extract::ws::Message::Close(None)).await;
}

// ---------- WebSocket：会话生命周期广播（跨端共享发现） ----------

/// GET /ws/sessions：全局会话生命周期事件流。任何客户端（exe/web）连接后，
/// 实时收到 created / closed / status 三种事件（PtySessionEvent JSON），
/// 实现「exe 建的终端 web 端自动出现」的双向发现。
async fn sessions_ws(
    State(state): State<WebState>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
    ws: WebSocketUpgrade,
) -> Response {
    if !is_authed(&headers, Some(&Query(query)), &state) {
        return (StatusCode::UNAUTHORIZED, "unauthorized").into_response();
    }
    ws.on_upgrade(move |socket| handle_sessions_ws(socket, state))
}

async fn handle_sessions_ws(mut socket: axum::extract::ws::WebSocket, state: WebState) {
    // 订阅全局生命周期事件流。receiver drop（连接关闭）即自动退订。
    let mut rx = state.pty.subscribe_sessions();
    info!("web ws connected: /ws/sessions (lifecycle broadcast)");
    while let Some(chunk) = rx.recv().await {
        if socket
            .send(axum::extract::ws::Message::Text(chunk))
            .await
            .is_err()
        {
            break;
        }
    }
    let _ = socket.send(axum::extract::ws::Message::Close(None)).await;
}

// ---------- 前端静态文件 ----------

fn mime_for_path(path: &std::path::Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "map" => "application/json; charset=utf-8",
        _ => "application/octet-stream",
    }
}

async fn frontend_handler(uri: Uri, State(state): State<WebState>, headers: HeaderMap) -> Response {
    if !is_authed(&headers, None, &state) {
        return Html(LOGIN_PAGE).into_response();
    }
    let rel = uri.path().trim_start_matches('/');
    let rel = if rel.is_empty() { "index.html" } else { rel };
    let dist = std::path::PathBuf::from(state.dist_dir.as_str());

    let mut file_path = dist.join(rel);
    // 防目录穿越 + SPA 回退到 index.html
    if !file_path.starts_with(&dist) || !file_path.is_file() {
        file_path = dist.join("index.html");
    }
    match std::fs::read(&file_path) {
        Ok(bytes) => {
            let mime = mime_for_path(&file_path);
            // 缓存策略：index.html 完全禁止缓存（no-store）—— 曾出现手机端顽固缓存
            // 旧 index.html 导致新构建（assets 文件名已变）永远加载不到的情况；
            // 带 hash 的 assets 长期 immutable（Vite 文件名含 hash，内容变文件名变）。
            let is_index = file_path.file_name().map_or(false, |n| n == "index.html");
            let cache_control: &str = if is_index {
                "no-store, must-revalidate"
            } else {
                "public, max-age=31536000, immutable"
            };
            (
                [
                    (header::CONTENT_TYPE, mime),
                    (header::CACHE_CONTROL, cache_control),
                ],
                bytes,
            )
                .into_response()
        }
        Err(e) => {
            warn!(
                "web frontend dist not found at {}: {} （请先 npm run build 或设置 CLI_MANAGER_DIST）",
                dist.display(),
                e
            );
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                "CLI-Manager 前端资源未找到。请在项目根目录执行 npm run build，或用环境变量 CLI_MANAGER_DIST 指定 dist 目录后重启。",
            )
                .into_response()
        }
    }
}

// ---------- 登录页（静态、自包含，dsh 同款思路：token 输入 → cookie） ----------

const LOGIN_PAGE: &str = r#"<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>CLI-Manager · 登录</title>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body {
    min-height: 100vh; display: flex; align-items: center; justify-content: center;
    background: #0b0e14; color: #c9d1d9;
    font-family: -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
  }
  .card {
    width: min(360px, 88vw); padding: 32px 28px; border-radius: 16px;
    background: #11151d; border: 1px solid #232a36;
    box-shadow: 0 12px 40px rgba(0,0,0,.45);
  }
  .logo { font-size: 22px; font-weight: 700; color: #e6edf3; letter-spacing: .5px; }
  .logo span { color: #7aa2f7; }
  .sub { margin-top: 6px; font-size: 13px; color: #8b949e; }
  label { display: block; margin: 22px 0 8px; font-size: 13px; color: #aeb6c0; }
  input {
    width: 100%; padding: 11px 14px; border-radius: 10px;
    border: 1px solid #2d3544; background: #0d1117; color: #e6edf3;
    font-size: 14px; outline: none; transition: border-color .15s;
  }
  input:focus { border-color: #7aa2f7; }
  button {
    width: 100%; margin-top: 20px; padding: 11px 0; border: none; border-radius: 10px;
    background: #7aa2f7; color: #0b0e14; font-size: 14px; font-weight: 600;
    cursor: pointer; transition: filter .15s;
  }
  button:hover { filter: brightness(1.1); }
  button:disabled { opacity: .6; cursor: not-allowed; }
  .err { margin-top: 12px; font-size: 12px; color: #f7768e; min-height: 16px; }
  .hint { margin-top: 16px; font-size: 11px; color: #5d6773; line-height: 1.6; }
  /* iOS Safari：聚焦字号 < 16px 的输入框会自动放大整页 —— 手机上直接给 16px。
     桌面端保持 14px，视觉不变。 */
  @media (max-width: 768px) {
    input { font-size: 16px !important; }
    .card { padding: 24px 20px; }
  }
</style>
</head>
<body>
  <div class="card">
    <div class="logo">CLI<span>-</span>Manager</div>
    <div class="sub">Web 模式 · 输入访问密码进入</div>
    <form id="f">
      <label for="t">访问密码</label>
      <input id="t" type="password" autocomplete="current-password" autofocus placeholder="请输入访问密码" />
      <button type="submit" id="b">进入</button>
      <div class="err" id="err"></div>
    </form>
    <div class="hint">密码由 CLI-Manager 启动时在日志中打印，或通过环境变量 CLI_MANAGER_WEB_PASSWORD 自定义。<br/>密码保存在本机 cookie，30 天内免重复输入。</div>
  </div>
  <script>
    (function () {
      var q = new URLSearchParams(location.search);
      var t = q.get('password');
      if (t) document.getElementById('t').value = t;
      document.getElementById('f').addEventListener('submit', function (e) {
        e.preventDefault();
        var v = document.getElementById('t').value.trim();
        var err = document.getElementById('err');
        var btn = document.getElementById('b');
        if (!v) { err.textContent = '请输入密码'; return; }
        btn.disabled = true;
        btn.textContent = '验证中…';
        fetch('/api/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password: v })
        }).then(function (r) {
          if (r.ok) {
            document.cookie = 'cli_manager_password=' + encodeURIComponent(v) + '; Path=/; Max-Age=2592000; SameSite=Strict';
            location.href = location.pathname + location.hash;
          } else {
            err.textContent = '密码错误，请重试';
            btn.disabled = false;
            btn.textContent = '进入';
          }
        }).catch(function () {
          err.textContent = '网络错误，请重试';
          btn.disabled = false;
          btn.textContent = '进入';
        });
      });
    })();
  </script>
</body>
</html>"#;

/// 解析 Web 访问密码：优先环境变量 CLI_MANAGER_WEB_PASSWORD，默认 `weilai14`（dsh 同款）。
pub fn resolve_password() -> String {
    std::env::var("CLI_MANAGER_WEB_PASSWORD").unwrap_or_else(|_| "weilai14".to_string())
}

/// 解析前端 dist 目录。依次尝试：环境变量 CLI_MANAGER_DIST → exe 相邻/上级 → 当前目录。
/// dev 模式下 exe 在 src-tauri/target/debug/，dist 在其上两级（项目根）。
pub fn resolve_dist_dir() -> String {
    if let Ok(d) = std::env::var("CLI_MANAGER_DIST") {
        if !d.trim().is_empty() && std::path::Path::new(&d).join("index.html").is_file() {
            return d;
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for candidate in [dir.join("dist"), dir.join("../../dist"), dir.join("../../../dist")] {
                if candidate.join("index.html").is_file() {
                    return candidate.to_string_lossy().into_owned();
                }
            }
        }
    }
    if std::path::Path::new("dist/index.html").is_file() {
        return "dist".to_string();
    }
    "".to_string()
}

// ---------- 启动 ----------

pub fn build_router(state: WebState) -> Router {
    use super::rest::{
        check_paths_exist, create_file, create_folder, db_execute, db_select, delete_file,
        get_app_version, git_diff, git_file_log, git_init, git_status, history_get_session,
        history_get_stats, history_list_prompts, history_list_sessions, history_search,
        list_project_files, move_file, read_file_content, read_sqlite_db, rename_file, copy_file,
        set_debug_logging, sync_download, sync_test_connection, sync_upload, write_file_content,
    };
    Router::new()
        .route("/api/login", post(login))
        .route("/api/projects", get(list_projects))
        // ---- SQLite SQL 代理（web 模式 db.ts）----
        .route("/api/db/execute", post(db_execute))
        .route("/api/db/select", post(db_select))
        // ---- 通用命令 REST ----
        .route("/api/fs/check-paths-exist", post(check_paths_exist))
        .route("/api/version", get(get_app_version))
        .route("/api/logging/set-debug", post(set_debug_logging))
        // ---- Git ----
        .route("/api/git/status", post(git_status))
        .route("/api/git/init", post(git_init))
        .route("/api/git/diff", post(git_diff))
        .route("/api/git/file-log", post(git_file_log))
        // ---- 文件树 ----
        .route("/api/file-tree/list", post(list_project_files))
        .route("/api/file-tree/read", post(read_file_content))
        .route("/api/file-tree/write", post(write_file_content))
        .route("/api/file-tree/create-file", post(create_file))
        .route("/api/file-tree/create-folder", post(create_folder))
        .route("/api/file-tree/delete", post(delete_file))
        .route("/api/file-tree/rename", post(rename_file))
        .route("/api/file-tree/copy", post(copy_file))
        .route("/api/file-tree/move", post(move_file))
        .route("/api/file-tree/sqlite", post(read_sqlite_db))
        // ---- 历史 ----
        .route("/api/history/sessions", get(history_list_sessions))
        .route("/api/history/session", post(history_get_session))
        .route("/api/history/search", get(history_search))
        .route("/api/history/prompts", get(history_list_prompts))
        .route("/api/history/stats", get(history_get_stats))
        // ---- 同步 ----
        .route("/api/sync/test", post(sync_test_connection))
        .route("/api/sync/upload", post(sync_upload))
        .route("/api/sync/download", post(sync_download))
        // ---- PTY 终端 ----
        .route("/api/terminal/create", post(create_terminal))
        .route("/api/terminal/write", post(write_terminal))
        .route("/api/terminal/resize", post(resize_terminal))
        .route("/api/terminal/close", post(close_terminal))
        .route("/api/terminal/status", get(terminal_status))
        .route("/api/terminal/sessions", get(terminal_sessions))
        .route("/api/terminal/take-over", post(take_terminal_over))
        // 注意：axum 0.7 的路径参数用 `:name` 语法（`{name}` 是 axum 0.8+ 才支持）
        .route("/ws/pty/:session_id", get(pty_ws))
        .route("/ws/sessions", get(sessions_ws))
        .fallback(frontend_handler)
        .layer(CorsLayer::permissive())
        // gzip 压缩：前端 bundle 1.26MB → ~360KB，手机/海外 frp 链路刷新快 3 倍+
        .layer(CompressionLayer::new())
        .with_state(state)
}

/// 绑定并启动 web server。port 固定 17999，host 默认 127.0.0.1。
pub async fn run(state: WebState, host: &str, port: u16) -> std::io::Result<()> {
    let app = build_router(state);
    let addr = format!("{host}:{port}");
    let listener = tokio::net::TcpListener::bind(&addr).await?;
    info!("CLI-Manager web server listening on http://{addr}");
    axum::serve(listener, app).await
}
