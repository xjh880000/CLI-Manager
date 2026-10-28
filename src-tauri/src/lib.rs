#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;
mod pty;
mod web;
mod webdav;
mod sync;

use log::LevelFilter;
use tauri_plugin_sql::{Builder as SqlBuilder, Migration, MigrationKind};
use tauri_plugin_log::{Builder as LogBuilder, Target, TargetKind, TimezoneStrategy};

fn migrations() -> Vec<Migration> {
    vec![
        Migration {
            version: 1,
            description: "create_projects_table",
            sql: "CREATE TABLE IF NOT EXISTS projects (
                id          TEXT PRIMARY KEY,
                name        TEXT NOT NULL,
                path        TEXT NOT NULL,
                group_name  TEXT NOT NULL DEFAULT '',
                sort_order  INTEGER NOT NULL DEFAULT 0,
                cli_tool    TEXT NOT NULL DEFAULT '',
                startup_cmd TEXT NOT NULL DEFAULT '',
                env_vars    TEXT NOT NULL DEFAULT '{}',
                created_at  TEXT NOT NULL,
                updated_at  TEXT NOT NULL
            )",
            kind: MigrationKind::Up,
        },
        Migration {
            version: 2,
            description: "create_command_templates_table",
            sql: "CREATE TABLE IF NOT EXISTS command_templates (
                id          TEXT PRIMARY KEY,
                project_id  TEXT,
                name        TEXT NOT NULL,
                command     TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                sort_order  INTEGER NOT NULL DEFAULT 0,
                FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
            )",
            kind: MigrationKind::Up,
        },
        Migration {
            version: 3,
            description: "create_groups_table_and_migrate",
            sql: "
                CREATE TABLE IF NOT EXISTS groups (
                    id          TEXT PRIMARY KEY,
                    name        TEXT NOT NULL,
                    parent_id   TEXT,
                    sort_order  INTEGER NOT NULL DEFAULT 0,
                    created_at  TEXT NOT NULL DEFAULT '',
                    FOREIGN KEY (parent_id) REFERENCES groups(id) ON DELETE CASCADE
                );

                ALTER TABLE projects ADD COLUMN group_id TEXT DEFAULT NULL REFERENCES groups(id) ON DELETE SET NULL;

                INSERT INTO groups (id, name, parent_id, sort_order, created_at)
                SELECT DISTINCT
                    lower(hex(randomblob(16))),
                    group_name,
                    NULL,
                    0,
                    strftime('%s','now') * 1000
                FROM projects
                WHERE group_name != '' AND group_name IS NOT NULL;

                UPDATE projects SET group_id = (
                    SELECT g.id FROM groups g WHERE g.name = projects.group_name AND g.parent_id IS NULL
                ) WHERE group_name != '' AND group_name IS NOT NULL;
            ",
            kind: MigrationKind::Up,
        },
        Migration {
            version: 4,
            description: "create_command_history_table",
            sql: "
                CREATE TABLE IF NOT EXISTS command_history (
                    id          TEXT PRIMARY KEY,
                    project_id  TEXT,
                    command     TEXT NOT NULL,
                    executed_at TEXT NOT NULL,
                    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
                );
                CREATE INDEX IF NOT EXISTS idx_command_history_project ON command_history(project_id);
                CREATE INDEX IF NOT EXISTS idx_command_history_time ON command_history(executed_at DESC);
            ",
            kind: MigrationKind::Up,
        },
        Migration {
            version: 5,
            description: "add_shell_to_projects",
            sql: "ALTER TABLE projects ADD COLUMN shell TEXT NOT NULL DEFAULT 'powershell';",
            kind: MigrationKind::Up,
        },
        Migration {
            version: 6,
            description: "create_session_meta_table",
            sql: "
                CREATE TABLE IF NOT EXISTS session_meta (
                    session_key TEXT PRIMARY KEY,
                    session_id  TEXT NOT NULL,
                    source      TEXT NOT NULL,
                    project_key TEXT NOT NULL,
                    file_path   TEXT NOT NULL,
                    alias       TEXT NOT NULL DEFAULT '',
                    starred     INTEGER NOT NULL DEFAULT 0,
                    tags_json   TEXT NOT NULL DEFAULT '[]',
                    updated_at  TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_session_meta_source ON session_meta(source);
                CREATE INDEX IF NOT EXISTS idx_session_meta_updated ON session_meta(updated_at DESC);
            ",
            kind: MigrationKind::Up,
        },
        Migration {
            version: 7,
            description: "create_sync_meta_table",
            sql: "
                CREATE TABLE IF NOT EXISTS sync_meta (
                    id TEXT PRIMARY KEY DEFAULT 'singleton',
                    device_id TEXT NOT NULL,
                    last_sync_at TEXT,
                    remote_version TEXT
                );
            ",
            kind: MigrationKind::Up,
        },
        Migration {
            version: 8,
            description: "create_session_stats_cache_table",
            sql: "
                CREATE TABLE IF NOT EXISTS session_stats_cache (
                    file_path       TEXT PRIMARY KEY,
                    file_mtime      INTEGER NOT NULL,
                    file_size       INTEGER NOT NULL,
                    title           TEXT,
                    message_count   INTEGER,
                    branch          TEXT,
                    cwd             TEXT,
                    input_tokens    INTEGER,
                    output_tokens   INTEGER,
                    dominant_model  TEXT
                );
            ",
            kind: MigrationKind::Up,
        },
    ]
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let debug_logs = cfg!(debug_assertions)
        || matches!(
            std::env::var("CLI_MANAGER_DEBUG")
                .unwrap_or_default()
                .to_lowercase()
                .as_str(),
            "1" | "true" | "yes" | "on"
        );
    let log_level = if debug_logs {
        LevelFilter::Debug
    } else {
        LevelFilter::Info
    };

    tauri::Builder::default()
        .plugin(
            LogBuilder::new()
                .level(log_level)
                .timezone_strategy(TimezoneStrategy::UseLocal)
                .targets([
                    Target::new(TargetKind::LogDir {
                        file_name: Some("cli-manager.log".into()),
                    }),
                    Target::new(TargetKind::Webview),
                    Target::new(TargetKind::Stdout),
                ])
                .build(),
        )
        .setup(move |app| {
            log::set_max_level(log_level);
            log::info!(
                "CLI-Manager started (log_level={})",
                if log_level == LevelFilter::Debug { "debug" } else { "info" }
            );

            // 注入 AppHandle：PtyManager 生命周期广播需要它 emit 桌面事件
            // （会话共享：exe 与 web 双向看到对方建/关终端）。
            use tauri::Manager as _;
            app.state::<pty::manager::PtyManager>()
                .set_app_handle(app.handle().clone());

            // 初始化历史扫描持久化缓存（session_stats_cache 表，web/桌面同库）。
            // 冷启动时先查 DB 命中则跳过文件全扫（历史列表 48s → 秒开）。
            let app_config_dir = app
                .path()
                .app_config_dir()
                .unwrap_or_else(|_| std::path::PathBuf::from("."));
            commands::history::init_session_cache_store(
                &app_config_dir.join("cli-manager.db").to_string_lossy(),
            );

            // ---- Web 模式：axum HTTP/WS 服务（浏览器/手机完整操作终端）----
            // 与桌面模式共用同一个 PtyManager / SQLite，桌面行为零影响。
            let web_state = {
                let pty = app.state::<pty::manager::PtyManager>().inner().clone();
                let password = web::server::resolve_password();
                let db_path = app
                    .path()
                    .app_config_dir()
                    .map(|d| d.join("cli-manager.db"))
                    .unwrap_or_else(|_| std::path::PathBuf::from("cli-manager.db"));
                let dist_dir = web::server::resolve_dist_dir();
                web::server::WebState {
                    pty,
                    password: std::sync::Arc::new(password),
                    db_path: std::sync::Arc::new(db_path.to_string_lossy().into_owned()),
                    dist_dir: std::sync::Arc::new(dist_dir),
                    app_handle: app.handle().clone(),
                }
            };
            let web_host = std::env::var("CLI_MANAGER_WEB_HOST")
                .unwrap_or_else(|_| "127.0.0.1".to_string());
            let web_port: u16 = 17999;
            log::info!(
                "Web 模式已启动：http://{web_host}:{web_port}/ 访问密码：{} （浏览器/手机可操作终端；桌面模式不受影响）",
                web_state.password
            );
            tauri::async_runtime::spawn(async move {
                if let Err(e) = web::server::run(web_state, &web_host, web_port).await {
                    log::error!("web server error: {}", e);
                }
            });
            Ok(())
        })
        .plugin(tauri_plugin_dialog::init())
        .manage(pty::manager::PtyManager::new())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(
            SqlBuilder::default()
                .add_migrations("sqlite:cli-manager.db", migrations())
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            commands::terminal::pty_create,
            commands::terminal::pty_write,
            commands::terminal::pty_resize,
            commands::terminal::pty_take_over,
            commands::terminal::pty_close,
            commands::terminal::pty_status,
            commands::terminal::pty_list_sessions,
            commands::logging::set_debug_logging,
            commands::fs::check_paths_exist,
            commands::shell::open_windows_terminal,
            commands::shell::open_in_vscode,
            commands::shell::open_in_explorer,
            commands::history::history_list_sessions,
            commands::history::history_get_session,
            commands::history::history_search,
            commands::history::history_list_prompts,
            commands::history::history_get_stats,
            commands::sync::sync_test_connection,
            commands::sync::sync_upload,
            commands::sync::sync_download,
            commands::version::get_app_version,
            commands::git::git_status,
            commands::git::git_init,
            commands::git::git_diff,
            commands::git::git_file_log,
            commands::file_tree::list_project_files,
            commands::file_tree::read_file_content,
            commands::file_tree::write_file_content,
            commands::file_tree::create_file,
            commands::file_tree::create_folder,
            commands::file_tree::delete_file,
            commands::file_tree::rename_file,
            commands::file_tree::copy_file,
            commands::file_tree::move_file,
            commands::file_tree::get_clipboard_files,
            commands::file_tree::read_sqlite_db,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
