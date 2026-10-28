use crate::pty::manager::{PtyManager, PtyProcessStatus, SessionMeta};
use log::{debug, error, info};
use std::collections::HashMap;
use tauri::AppHandle;
use uuid::Uuid;

#[tauri::command]
pub async fn pty_create(
    app_handle: AppHandle,
    pty_manager: tauri::State<'_, PtyManager>,
    cwd: Option<String>,
    env_vars: Option<HashMap<String, String>>,
    shell: Option<String>,
    panel: Option<bool>,
    cols: Option<u16>,
    rows: Option<u16>,
    startup_cmd: Option<String>,
) -> Result<String, String> {
    let session_id = Uuid::new_v4().to_string();
    let env_count = env_vars.as_ref().map(|vars| vars.len()).unwrap_or(0);
    info!(
        "pty_create requested: session_id={}, cwd={:?}, shell={:?}, env_vars={}, panel={}, cols={:?}, rows={:?}",
        session_id, cwd, shell, env_count, panel.unwrap_or(false), cols, rows
    );
    pty_manager
        .create(
            &session_id,
            cwd.as_deref(),
            env_vars,
            shell.as_deref(),
            panel.unwrap_or(false),
            cols,
            rows,
            startup_cmd.as_deref(),
            "desktop",
            app_handle,
        )
        .map_err(|err| {
            error!("pty_create failed: session_id={}, error={}", session_id, err);
            err
        })?;
    info!("pty_create succeeded: session_id={}", session_id);
    Ok(session_id)
}

#[tauri::command]
pub async fn pty_write(
    pty_manager: tauri::State<'_, PtyManager>,
    session_id: String,
    data: String,
) -> Result<(), String> {
    pty_manager.write(&session_id, &data).map_err(|err| {
        error!("pty_write failed: session_id={}, error={}", session_id, err);
        err
    })
}

#[tauri::command]
pub async fn pty_resize(
    pty_manager: tauri::State<'_, PtyManager>,
    session_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    debug!(
        "pty_resize requested: session_id={}, cols={}, rows={}",
        session_id, cols, rows
    );
    // 只有创建者能改尺寸（同 web 侧）：另一端只照抄当前列数，绝不反向写宽度，
    // 否则会把对方正在看的终端拉成不同宽度 → 满屏叠字且永不自愈。
    pty_manager
        .resize_by(&session_id, cols, rows, "desktop")
        .map_err(|err| {
            error!("pty_resize failed: session_id={}, error={}", session_id, err);
            err
        })
}

/// 接管终端尺寸控制权（把 owner 改成 desktop）。
/// 对端（web）创建的终端想在桌面按自己宽度显示时调用；接管后广播尺寸，
/// 两端同步成同一列数，不会出现"一端窄一端宽"。
#[tauri::command]
pub async fn pty_take_over(
    pty_manager: tauri::State<'_, PtyManager>,
    session_id: String,
) -> Result<(), String> {
    if pty_manager.take_over(&session_id, "desktop") {
        Ok(())
    } else {
        Err(format!("session {session_id} not found"))
    }
}

#[tauri::command]
pub async fn pty_close(
    pty_manager: tauri::State<'_, PtyManager>,
    session_id: String,
) -> Result<(), String> {
    debug!("pty_close requested: session_id={}", session_id);
    pty_manager.close(&session_id).map_err(|err| {
        error!("pty_close failed: session_id={}, error={}", session_id, err);
        err
    })
}

#[tauri::command]
pub async fn pty_status(
    pty_manager: tauri::State<'_, PtyManager>,
) -> Result<HashMap<String, PtyProcessStatus>, String> {
    debug!("pty_status requested");
    Ok(pty_manager.status_all())
}

#[tauri::command]
pub async fn pty_list_sessions(
    pty_manager: tauri::State<'_, PtyManager>,
) -> Result<Vec<SessionMeta>, String> {
    debug!("pty_list_sessions requested");
    Ok(pty_manager.list_sessions())
}
