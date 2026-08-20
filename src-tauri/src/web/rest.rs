//! Web REST 扩展：SQLite SQL 代理 + 全命令 REST（历史/文件树/Git/同步/版本/路径检查）。
//! 前端 `src/lib/db.ts` 在 web 模式把 execute/select 走这里的 SQL 代理，store 代码零改动；
//! 其余命令 REST 让浏览器调用与桌面 invoke 相同的 Rust 纯函数。

use super::server::WebState;
use axum::{
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use log::{error, info};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

// ---------- 认证辅助（复用 server.rs 的 is_authed） ----------

pub fn check_auth(state: &WebState, headers: &HeaderMap) -> Result<(), Response> {
    if super::server::is_authed(headers, None, state) {
        Ok(())
    } else {
        Err((
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({ "error": "unauthorized" })),
        )
            .into_response())
    }
}

fn internal_err(e: impl std::fmt::Display) -> Response {
    error!("web rest error: {}", e);
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(serde_json::json!({ "error": e.to_string() })),
    )
        .into_response()
}

// ---------- SQLite SQL 代理（web 模式 db.ts 的 execute/select） ----------
// 前端 SQL 使用 tauri-plugin-sql 的 `$N` 位置参数；rusqlite 需要 `?N`，这里做转换。
// 只读数据与桌面同一 cli-manager.db，Web 与桌面共享数据（后端主源）。

#[derive(Deserialize)]
pub struct DbExecBody {
    sql: String,
    #[serde(default)]
    params: Vec<serde_json::Value>,
}

#[derive(Deserialize)]
pub struct DbSelectBody {
    sql: String,
    #[serde(default)]
    params: Vec<serde_json::Value>,
}

fn convert_placeholders(sql: &str) -> String {
    // `$1`、`$2` … → `?1`、`?2`（rusqlite 位置参数）。避免改动字符串字面量中的 `$`。
    let mut out = String::with_capacity(sql.len());
    let mut chars = sql.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '$' {
            // 收集后续数字
            let mut digits = String::new();
            while let Some(&d) = chars.peek() {
                if d.is_ascii_digit() {
                    digits.push(d);
                    chars.next();
                } else {
                    break;
                }
            }
            if !digits.is_empty() {
                out.push('?');
                out.push_str(&digits);
            } else {
                out.push('$');
            }
        } else {
            out.push(c);
        }
    }
    out
}

fn to_sql_params(params: Vec<serde_json::Value>) -> Vec<rusqlite::types::Value> {
    params
        .into_iter()
        .map(|v| match v {
            serde_json::Value::Null => rusqlite::types::Value::Null,
            serde_json::Value::Bool(b) => rusqlite::types::Value::Integer(if b { 1 } else { 0 }),
            serde_json::Value::Number(n) => {
                if let Some(i) = n.as_i64() {
                    rusqlite::types::Value::Integer(i)
                } else if let Some(u) = n.as_u64() {
                    rusqlite::types::Value::Integer(u as i64)
                } else {
                    rusqlite::types::Value::Real(n.as_f64().unwrap_or(0.0))
                }
            }
            serde_json::Value::String(s) => rusqlite::types::Value::Text(s),
            _ => rusqlite::types::Value::Null,
        })
        .collect()
}

fn row_to_json(row: &rusqlite::Row) -> rusqlite::Result<serde_json::Value> {
    use rusqlite::types::Value as SqlValue;
    let mut obj = serde_json::Map::new();
    for (i, col_name) in row.as_ref().column_names().iter().enumerate() {
        let value: SqlValue = row.get(i)?;
        let json = match value {
            SqlValue::Null => serde_json::Value::Null,
            SqlValue::Integer(i) => serde_json::Value::from(i),
            SqlValue::Real(f) => serde_json::Value::from(f),
            SqlValue::Text(t) => serde_json::Value::String(t),
            SqlValue::Blob(b) => serde_json::Value::String(format!("<blob {} bytes>", b.len())),
        };
        obj.insert(col_name.to_string(), json);
    }
    Ok(serde_json::Value::Object(obj))
}

fn open_db(db_path: &str) -> Result<rusqlite::Connection, String> {
    rusqlite::Connection::open(db_path).map_err(|e| format!("open db failed: {e}"))
}

pub async fn db_execute(
    State(state): State<WebState>,
    headers: HeaderMap,
    Json(body): Json<DbExecBody>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers) {
        return resp;
    }
    let sql = convert_placeholders(&body.sql);
    let params = to_sql_params(body.params);
    let db_path = state.db_path.clone();
    let result = tokio::task::spawn_blocking(move || {
        let conn = open_db(&db_path)?;
        let affected = conn
            .execute(&sql, rusqlite::params_from_iter(params.iter()))
            .map_err(|e| format!("execute failed: {e}"))?;
        Ok::<i64, String>(affected as i64)
    })
    .await;
    match result {
        Ok(Ok(affected)) => Json(serde_json::json!({ "rowsAffected": affected })).into_response(),
        Ok(Err(e)) => internal_err(e),
        Err(e) => internal_err(format!("task failed: {e}")),
    }
}

pub async fn db_select(
    State(state): State<WebState>,
    headers: HeaderMap,
    Json(body): Json<DbSelectBody>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers) {
        return resp;
    }
    let sql = convert_placeholders(&body.sql);
    let params = to_sql_params(body.params);
    let db_path = state.db_path.clone();
    let result = tokio::task::spawn_blocking(move || {
        let conn = open_db(&db_path)?;
        let mut stmt = conn.prepare(&sql).map_err(|e| format!("prepare failed: {e}"))?;
        let rows = stmt
            .query_map(rusqlite::params_from_iter(params.iter()), row_to_json)
            .map_err(|e| format!("query failed: {e}"))?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| format!("row failed: {e}"))?);
        }
        Ok::<Vec<serde_json::Value>, String>(out)
    })
    .await;
    match result {
        Ok(Ok(rows)) => Json(rows).into_response(),
        Ok(Err(e)) => internal_err(e),
        Err(e) => internal_err(format!("task failed: {e}")),
    }
}

// ---------- 通用 JSON 包装：调用 commands 纯函数 ----------

fn as_ok<T: Serialize>(result: Result<T, String>) -> Response {
    match result {
        Ok(v) => Json(v).into_response(),
        Err(e) => internal_err(e),
    }
}

#[derive(Deserialize)]
pub struct PathsBody {
    paths: Vec<String>,
}

pub async fn check_paths_exist(
    State(state): State<WebState>,
    headers: HeaderMap,
    Json(body): Json<PathsBody>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers) {
        return resp;
    }
    let result = crate::commands::fs::check_paths_exist(body.paths)
        .await
        .map_err(|e| e.to_string());
    as_ok(result)
}

// ---------- Git REST ----------

#[derive(Deserialize)]
pub struct ProjectPathBody {
    project_path: String,
}

pub async fn git_status(
    State(state): State<WebState>,
    headers: HeaderMap,
    Json(body): Json<ProjectPathBody>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers) {
        return resp;
    }
    as_ok(crate::commands::git::git_status(body.project_path).await.map_err(|e| e.to_string()))
}

pub async fn git_init(
    State(state): State<WebState>,
    headers: HeaderMap,
    Json(body): Json<ProjectPathBody>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers) {
        return resp;
    }
    as_ok(crate::commands::git::git_init(body.project_path).await.map_err(|e| e.to_string()))
}

#[derive(Deserialize)]
pub struct GitDiffBody {
    project_path: String,
    file_path: String,
}

pub async fn git_diff(
    State(state): State<WebState>,
    headers: HeaderMap,
    Json(body): Json<GitDiffBody>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers) {
        return resp;
    }
    as_ok(crate::commands::git::git_diff(body.project_path, body.file_path).await.map_err(|e| e.to_string()))
}

#[derive(Deserialize)]
pub struct GitFileLogBody {
    project_path: String,
    file_path: Option<String>,
    max_count: Option<usize>,
}

pub async fn git_file_log(
    State(state): State<WebState>,
    headers: HeaderMap,
    Json(body): Json<GitFileLogBody>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers) {
        return resp;
    }
    as_ok(
        crate::commands::git::git_file_log(body.project_path, body.file_path, body.max_count)
            .await
            .map_err(|e| e.to_string()),
    )
}

// ---------- 文件树 REST ----------

pub async fn list_project_files(
    State(state): State<WebState>,
    headers: HeaderMap,
    Json(body): Json<ProjectPathBody>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers) {
        return resp;
    }
    as_ok(crate::commands::file_tree::list_project_files(body.project_path).await.map_err(|e| e.to_string()))
}

#[derive(Deserialize)]
pub struct FilePathBody {
    file_path: String,
}

pub async fn read_file_content(
    State(state): State<WebState>,
    headers: HeaderMap,
    Json(body): Json<FilePathBody>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers) {
        return resp;
    }
    as_ok(crate::commands::file_tree::read_file_content(body.file_path).await.map_err(|e| e.to_string()))
}

#[derive(Deserialize)]
pub struct WriteFileBody {
    file_path: String,
    content: String,
}

pub async fn write_file_content(
    State(state): State<WebState>,
    headers: HeaderMap,
    Json(body): Json<WriteFileBody>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers) {
        return resp;
    }
    as_ok(crate::commands::file_tree::write_file_content(body.file_path, body.content).await.map_err(|e| e.to_string()))
}

#[derive(Deserialize)]
pub struct CreateFileBody {
    file_path: String,
    content: Option<String>,
}

pub async fn create_file(
    State(state): State<WebState>,
    headers: HeaderMap,
    Json(body): Json<CreateFileBody>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers) {
        return resp;
    }
    as_ok(crate::commands::file_tree::create_file(body.file_path, body.content).await.map_err(|e| e.to_string()))
}

#[derive(Deserialize)]
pub struct FolderPathBody {
    folder_path: String,
}

pub async fn create_folder(
    State(state): State<WebState>,
    headers: HeaderMap,
    Json(body): Json<FolderPathBody>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers) {
        return resp;
    }
    as_ok(crate::commands::file_tree::create_folder(body.folder_path).await.map_err(|e| e.to_string()))
}

pub async fn delete_file(
    State(state): State<WebState>,
    headers: HeaderMap,
    Json(body): Json<FilePathBody>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers) {
        return resp;
    }
    as_ok(crate::commands::file_tree::delete_file(body.file_path).await.map_err(|e| e.to_string()))
}

#[derive(Deserialize)]
pub struct RenameFileBody {
    old_path: String,
    new_path: String,
}

pub async fn rename_file(
    State(state): State<WebState>,
    headers: HeaderMap,
    Json(body): Json<RenameFileBody>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers) {
        return resp;
    }
    as_ok(crate::commands::file_tree::rename_file(body.old_path, body.new_path).await.map_err(|e| e.to_string()))
}

#[derive(Deserialize)]
pub struct CopyFileBody {
    source_path: String,
    dest_path: String,
}

pub async fn copy_file(
    State(state): State<WebState>,
    headers: HeaderMap,
    Json(body): Json<CopyFileBody>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers) {
        return resp;
    }
    as_ok(crate::commands::file_tree::copy_file(body.source_path, body.dest_path).await.map_err(|e| e.to_string()))
}

pub async fn move_file(
    State(state): State<WebState>,
    headers: HeaderMap,
    Json(body): Json<CopyFileBody>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers) {
        return resp;
    }
    as_ok(crate::commands::file_tree::move_file(body.source_path, body.dest_path).await.map_err(|e| e.to_string()))
}

#[derive(Deserialize)]
pub struct SqliteFileBody {
    file_path: String,
}

pub async fn read_sqlite_db(
    State(state): State<WebState>,
    headers: HeaderMap,
    Json(body): Json<SqliteFileBody>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers) {
        return resp;
    }
    as_ok(crate::commands::file_tree::read_sqlite_db(body.file_path).await.map_err(|e| e.to_string()))
}

// 剪贴板在 web 模式下由浏览器 navigator.clipboard 提供，这里返回空（前端 web 分支自行处理）。

// ---------- 历史 REST ----------

pub async fn history_list_sessions(
    State(state): State<WebState>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers) {
        return resp;
    }
    let limit = q.get("limit").and_then(|v| v.parse::<usize>().ok());
    as_ok(
        crate::commands::history::history_list_sessions(
            q.get("source").cloned(),
            q.get("query").cloned(),
            limit,
        )
        .await
        .map_err(|e| e.to_string()),
    )
}

#[derive(Deserialize)]
pub struct HistorySessionBody {
    file_path: String,
    source: String,
    project_key: String,
}

pub async fn history_get_session(
    State(state): State<WebState>,
    headers: HeaderMap,
    Json(body): Json<HistorySessionBody>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers) {
        return resp;
    }
    as_ok(
        crate::commands::history::history_get_session(body.file_path, body.source, body.project_key)
            .await
            .map_err(|e| e.to_string()),
    )
}

pub async fn history_search(
    State(state): State<WebState>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers) {
        return resp;
    }
    let limit = q.get("limit").and_then(|v| v.parse::<usize>().ok());
    as_ok(
        crate::commands::history::history_search(
            q.get("query").cloned().unwrap_or_default(),
            q.get("source").cloned(),
            limit,
        )
        .await
        .map_err(|e| e.to_string()),
    )
}

pub async fn history_list_prompts(
    State(state): State<WebState>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers) {
        return resp;
    }
    let limit = q.get("limit").and_then(|v| v.parse::<usize>().ok());
    as_ok(
        crate::commands::history::history_list_prompts(
            q.get("scope").cloned(),
            q.get("source").cloned(),
            q.get("project_key").cloned(),
            q.get("file_path").cloned(),
            q.get("query").cloned(),
            limit,
        )
        .await
        .map_err(|e| e.to_string()),
    )
}

pub async fn history_get_stats(
    State(state): State<WebState>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers) {
        return resp;
    }
    let range_days = q.get("range_days").and_then(|v| v.parse::<usize>().ok());
    as_ok(
        crate::commands::history::history_get_stats(
            q.get("source").cloned(),
            q.get("project_key").cloned(),
            range_days,
        )
        .await
        .map_err(|e| e.to_string()),
    )
}

// ---------- 同步 REST ----------

pub async fn sync_test_connection(
    State(state): State<WebState>,
    headers: HeaderMap,
    Json(body): Json<crate::commands::sync::SyncConfigInput>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers) {
        return resp;
    }
    as_ok(crate::commands::sync::sync_test_connection(body).await.map_err(|e| e.to_string()))
}

#[derive(Deserialize)]
pub struct SyncUploadBody {
    config: crate::commands::sync::SyncConfigInput,
    data: crate::sync::SyncData,
}

pub async fn sync_upload(
    State(state): State<WebState>,
    headers: HeaderMap,
    Json(body): Json<SyncUploadBody>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers) {
        return resp;
    }
    as_ok(crate::commands::sync::sync_upload(body.config, body.data).await.map_err(|e| e.to_string()))
}

#[derive(Deserialize)]
pub struct SyncDownloadBody {
    config: crate::commands::sync::SyncConfigInput,
    local_data: Option<crate::sync::SyncData>,
    force: bool,
}

pub async fn sync_download(
    State(state): State<WebState>,
    headers: HeaderMap,
    Json(body): Json<SyncDownloadBody>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers) {
        return resp;
    }
    as_ok(crate::commands::sync::sync_download(body.config, body.local_data, body.force).await.map_err(|e| e.to_string()))
}

// ---------- 版本 REST ----------

pub async fn get_app_version(State(state): State<WebState>, headers: HeaderMap) -> Response {
    if let Err(resp) = check_auth(&state, &headers) {
        return resp;
    }
    let app = state.app_handle.clone();
    let version = crate::commands::version::get_app_version(app);
    Json(version).into_response()
}

// ---------- 日志 ----------

pub async fn set_debug_logging(
    State(state): State<WebState>,
    headers: HeaderMap,
    Json(body): Json<serde_json::Value>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers) {
        return resp;
    }
    let enabled = body.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false);
    if enabled {
        info!("web: debug logging enabled");
    }
    StatusCode::OK.into_response()
}
