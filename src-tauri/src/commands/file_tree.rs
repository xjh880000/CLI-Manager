use serde::Serialize;
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Serialize)]
pub struct FileNode {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub children: Vec<FileNode>,
}

#[derive(Debug, Clone, Serialize)]
pub struct FileTreePayload {
    pub name: String,
    pub children: Vec<FileNode>,
}

#[derive(Debug, Clone, Serialize)]
pub struct FileContentPayload {
    pub path: String,
    pub content: String,
    pub size: u64,
    pub is_binary: bool,
    pub mime_type: String,
}

fn should_ignore(name: &str, is_dir: bool) -> bool {
    let heavy_dirs = [
        "node_modules", "target", ".git", ".vscode", ".idea",
        ".next", ".nuxt", ".cache", "dist", "build",
        "__pycache__", ".pytest_cache", ".tox", "venv",
    ];
    let ignore_files = [".DS_Store", "Thumbs.db"];

    if is_dir {
        heavy_dirs.contains(&name)
    } else {
        ignore_files.contains(&name)
    }
}

fn build_tree(dir_path: &Path, depth: u8, max_depth: u8) -> Result<Vec<FileNode>, String> {
    if depth >= max_depth {
        return Ok(Vec::new());
    }

    let mut entries: Vec<_> = fs::read_dir(dir_path)
        .map_err(|e| format!("read_dir failed: {}", e))?
        .filter_map(|e| e.ok())
        .collect();

    // sort dirs first, then alphabetically
    entries.sort_by(|a, b| {
        let a_is_dir = a.file_type().map(|t| t.is_dir()).unwrap_or(false);
        let b_is_dir = b.file_type().map(|t| t.is_dir()).unwrap_or(false);
        match (a_is_dir, b_is_dir) {
            (true, false) => std::cmp::Ordering::Less,
            (false, true) => std::cmp::Ordering::Greater,
            _ => a.file_name().cmp(&b.file_name()),
        }
    });

    let mut nodes = Vec::new();
    for entry in entries {
        let name = entry.file_name().to_string_lossy().to_string();
        let path = entry.path();
        let is_dir = path.is_dir();

        // always skip .git
        if name == ".git" {
            continue;
        }

        // skip hidden dirs at non-root levels
        if name.starts_with('.') && is_dir && depth > 0 {
            continue;
        }

        if should_ignore(&name, is_dir) {
            continue;
        }

        let children = if is_dir {
            build_tree(&path, depth + 1, max_depth)?
        } else {
            Vec::new()
        };

        nodes.push(FileNode {
            name,
            path: path.to_string_lossy().to_string(),
            is_dir,
            children,
        });
    }

    Ok(nodes)
}

#[tauri::command]
pub async fn list_project_files(project_path: String) -> Result<FileTreePayload, String> {
    tokio::task::spawn_blocking(move || {
        let dir_path = std::path::Path::new(&project_path);
        if !dir_path.is_dir() {
            return Err(format!("路径不存在: {}", project_path));
        }

        let name = dir_path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| project_path.clone());

        let children = build_tree(dir_path, 0, 8)?;

        Ok(FileTreePayload { name, children })
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?
}

#[tauri::command]
pub async fn read_file_content(file_path: String) -> Result<FileContentPayload, String> {
    tokio::task::spawn_blocking(move || {
        let path = std::path::Path::new(&file_path);
        if !path.exists() {
            return Err(format!("文件不存在: {}", file_path));
        }

        let size = path.metadata().map(|m| m.len()).unwrap_or(0);
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();

        // 图片扩展名 → 返回 base64 data URL
        let image_mimes: [(&str, &str); 8] = [
            ("png", "image/png"),
            ("jpg", "image/jpeg"),
            ("jpeg", "image/jpeg"),
            ("gif", "image/gif"),
            ("ico", "image/x-icon"),
            ("svg", "image/svg+xml"),
            ("webp", "image/webp"),
            ("bmp", "image/bmp"),
        ];

        if let Some((_, mime)) = image_mimes.iter().find(|(e, _)| *e == ext) {
            let bytes = fs::read(path).map_err(|e| format!("读取文件失败: {}", e))?;
            let data_url = format!("data:{};base64,{}", mime, base64_encode(&bytes));
            return Ok(FileContentPayload {
                path: file_path,
                content: data_url,
                size,
                is_binary: true,
                mime_type: mime.to_string(),
            });
        }

        // 其他二进制扩展名
        let binary_extensions = ["exe", "dll", "so", "dylib", "bin", "pdf", "zip", "tar", "gz", "rar"];
        if binary_extensions.contains(&ext.as_str()) || size > 1024 * 1024 {
            return Ok(FileContentPayload {
                path: file_path,
                content: format!("[二进制文件或大文件，大小: {} bytes]", size),
                size,
                is_binary: true,
                mime_type: String::new(),
            });
        }

        // 文本文件
        let content = fs::read_to_string(path).map_err(|e| format!("读取文件失败: {}", e))?;

        Ok(FileContentPayload {
            path: file_path,
            content,
            size,
            is_binary: false,
            mime_type: String::new(),
        })
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?
}

#[tauri::command]
pub async fn write_file_content(file_path: String, content: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let path = std::path::Path::new(&file_path);
        // 确保父目录存在
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {}", e))?;
        }
        fs::write(path, content).map_err(|e| format!("写入文件失败: {}", e))?;
        Ok(())
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?
}

#[tauri::command]
pub async fn create_file(file_path: String, content: Option<String>) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let path = std::path::Path::new(&file_path);
        if path.exists() {
            return Err(format!("文件已存在: {}", file_path));
        }
        // 确保父目录存在
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {}", e))?;
        }
        let file_content = content.unwrap_or_default();
        fs::write(path, file_content).map_err(|e| format!("创建文件失败: {}", e))?;
        Ok(())
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?
}

#[tauri::command]
pub async fn create_folder(folder_path: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let path = std::path::Path::new(&folder_path);
        if path.exists() {
            return Err(format!("目录已存在: {}", folder_path));
        }
        fs::create_dir_all(path).map_err(|e| format!("创建目录失败: {}", e))?;
        Ok(())
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?
}

#[tauri::command]
pub async fn delete_file(file_path: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let path = std::path::Path::new(&file_path);
        if !path.exists() {
            return Err(format!("文件不存在: {}", file_path));
        }
        if path.is_dir() {
            fs::remove_dir_all(path).map_err(|e| format!("删除目录失败: {}", e))?;
        } else {
            fs::remove_file(path).map_err(|e| format!("删除文件失败: {}", e))?;
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?
}

#[tauri::command]
pub async fn rename_file(old_path: String, new_path: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let old = std::path::Path::new(&old_path);
        let new = std::path::Path::new(&new_path);
        if !old.exists() {
            return Err(format!("源文件不存在: {}", old_path));
        }
        if new.exists() {
            return Err(format!("目标文件已存在: {}", new_path));
        }
        // 确保目标父目录存在
        if let Some(parent) = new.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {}", e))?;
        }
        fs::rename(old, new).map_err(|e| format!("重命名失败: {}", e))?;
        Ok(())
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?
}

/// 递归复制目录
fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| format!("创建目录失败: {}", e))?;

    for entry in fs::read_dir(src).map_err(|e| format!("读取目录失败: {}", e))? {
        let entry = entry.map_err(|e| format!("读取目录项失败: {}", e))?;
        let src_path = entry.path();
        let dst_path = dst.join(entry.file_name());

        if src_path.is_dir() {
            copy_dir_recursive(&src_path, &dst_path)?;
        } else {
            fs::copy(&src_path, &dst_path).map_err(|e| format!("复制文件失败: {}", e))?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn copy_file(source_path: String, dest_path: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let src = std::path::Path::new(&source_path);
        let dst = std::path::Path::new(&dest_path);

        if !src.exists() {
            return Err(format!("源文件不存在: {}", source_path));
        }
        if dst.exists() {
            return Err(format!("目标文件已存在: {}", dest_path));
        }

        // 确保目标父目录存在
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {}", e))?;
        }

        if src.is_dir() {
            copy_dir_recursive(src, dst)?;
        } else {
            fs::copy(src, dst).map_err(|e| format!("复制文件失败: {}", e))?;
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?
}

#[tauri::command]
pub async fn move_file(source_path: String, dest_path: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let src = std::path::Path::new(&source_path);
        let dst = std::path::Path::new(&dest_path);

        if !src.exists() {
            return Err(format!("源文件不存在: {}", source_path));
        }
        if dst.exists() {
            return Err(format!("目标文件已存在: {}", dest_path));
        }

        // 确保目标父目录存在
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {}", e))?;
        }

        // 先尝试直接重命名（同盘快速移动）
        if fs::rename(src, dst).is_ok() {
            return Ok(());
        }

        // 跨盘：复制后删除
        if src.is_dir() {
            copy_dir_recursive(src, dst)?;
            fs::remove_dir_all(src).map_err(|e| format!("删除源目录失败: {}", e))?;
        } else {
            fs::copy(src, dst).map_err(|e| format!("复制文件失败: {}", e))?;
            fs::remove_file(src).map_err(|e| format!("删除源文件失败: {}", e))?;
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?
}

/// 从系统剪贴板读取文件路径列表
#[tauri::command]
pub async fn get_clipboard_files() -> Result<Vec<String>, String> {
    tokio::task::spawn_blocking(move || {
        let mut clipboard = arboard::Clipboard::new()
            .map_err(|e| format!("无法访问剪贴板: {}", e))?;

        // 尝试读取文件列表（仅Windows支持）
        #[cfg(target_os = "windows")]
        {
            if let Ok(files) = clipboard.get().file_list() {
                let paths: Vec<String> = files
                    .iter()
                    .map(|p| p.to_string_lossy().to_string())
                    .collect();
                if !paths.is_empty() {
                    return Ok(paths);
                }
            }
        }

        // 备用：读取文本，检查是否是有效的文件路径
        if let Ok(text) = clipboard.get_text() {
            let text = text.trim().to_string();
            if !text.is_empty() {
                let path = std::path::Path::new(&text);
                if path.exists() {
                    return Ok(vec![text]);
                }
            }
        }

        Ok(Vec::new())
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?
}

use rusqlite::Connection;

#[derive(Debug, Clone, Serialize)]
pub struct SqliteTableInfo {
    pub name: String,
    pub columns: Vec<SqliteColumnInfo>,
    pub rows: Vec<Vec<serde_json::Value>>,
    pub row_count: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct SqliteColumnInfo {
    pub name: String,
    pub col_type: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct SqliteDbPayload {
    pub file_path: String,
    pub tables: Vec<SqliteTableInfo>,
    pub error: Option<String>,
}

#[tauri::command]
pub async fn read_sqlite_db(file_path: String) -> Result<SqliteDbPayload, String> {
    tokio::task::spawn_blocking(move || {
        let path = std::path::Path::new(&file_path);
        if !path.exists() {
            return Ok(SqliteDbPayload {
                file_path,
                tables: Vec::new(),
                error: Some("文件不存在".to_string()),
            });
        }

        let conn = match Connection::open(&file_path) {
            Ok(c) => c,
            Err(e) => {
                return Ok(SqliteDbPayload {
                    file_path,
                    tables: Vec::new(),
                    error: Some(format!("无法打开数据库: {}", e)),
                });
            }
        };

        // 获取所有表名（排除 sqlite_ 系统表）
        let mut stmt = match conn.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name") {
            Ok(s) => s,
            Err(e) => {
                return Ok(SqliteDbPayload {
                    file_path,
                    tables: Vec::new(),
                    error: Some(format!("读取表结构失败: {}", e)),
                });
            }
        };

        let table_names: Vec<String> = match stmt.query_map([], |row| row.get(0)) {
            Ok(rows) => rows.filter_map(|r| r.ok()).collect(),
            Err(_) => Vec::new(),
        };

        if table_names.is_empty() {
            return Ok(SqliteDbPayload {
                file_path,
                tables: Vec::new(),
                error: Some("数据库中未找到用户表".to_string()),
            });
        }

        let mut tables = Vec::new();

        for name in &table_names {
            // 获取列信息
            let pragma_sql = format!("PRAGMA table_info(\"{}\")", name);
            let columns = match conn.prepare(&pragma_sql) {
                Ok(mut stmt) => {
                    match stmt.query_map([], |row| {
                        Ok(SqliteColumnInfo {
                            name: row.get(1)?,
                            col_type: row.get::<_, String>(2).unwrap_or_default(),
                        })
                    }) {
                        Ok(rows) => rows.filter_map(|r| r.ok()).collect(),
                        Err(_) => Vec::new(),
                    }
                }
                Err(_) => Vec::new(),
            };

            if columns.is_empty() {
                tables.push(SqliteTableInfo {
                    name: name.clone(),
                    columns: Vec::new(),
                    rows: Vec::new(),
                    row_count: 0,
                });
                continue;
            }

            // 获取行数
            let count_sql = format!("SELECT COUNT(*) FROM \"{}\"", name);
            let row_count = conn.prepare(&count_sql)
                .and_then(|mut stmt| stmt.query_row([], |row| row.get::<_, i64>(0)))
                .unwrap_or(0) as usize;

            // 获取前 100 行数据
            let data_sql = format!("SELECT * FROM \"{}\" LIMIT 100", name);
            let rows = match conn.prepare(&data_sql) {
                Ok(mut stmt) => {
                    match stmt.query_map([], |row| {
                        let mut values = Vec::new();
                        for i in 0..columns.len() {
                            let val = match row.get_ref(i) {
                                Ok(rusqlite::types::ValueRef::Null) => serde_json::Value::Null,
                                Ok(rusqlite::types::ValueRef::Integer(n)) => serde_json::Value::Number(n.into()),
                                Ok(rusqlite::types::ValueRef::Real(f)) => {
                                    if let Some(n) = serde_json::Number::from_f64(f) {
                                        serde_json::Value::Number(n)
                                    } else {
                                        serde_json::Value::String(f.to_string())
                                    }
                                }
                                Ok(rusqlite::types::ValueRef::Text(t)) => {
                                    let s = String::from_utf8_lossy(t).to_string();
                                    serde_json::Value::String(s)
                                }
                                Ok(rusqlite::types::ValueRef::Blob(_)) => serde_json::Value::String("[BLOB]".to_string()),
                                Err(_) => serde_json::Value::Null,
                            };
                            values.push(val);
                        }
                        Ok(values)
                    }) {
                        Ok(rows) => rows.filter_map(|r| r.ok()).collect(),
                        Err(_) => Vec::new(),
                    }
                }
                Err(_) => Vec::new(),
            };

            tables.push(SqliteTableInfo {
                name: name.clone(),
                columns,
                rows,
                row_count,
            });
        }

        Ok(SqliteDbPayload {
            file_path,
            tables,
            error: None,
        })
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?
}

fn base64_encode(bytes: &[u8]) -> String {
    const CHARS: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut result = Vec::with_capacity((bytes.len() + 2) / 3 * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        result.push(CHARS[((triple >> 18) & 0x3F) as usize]);
        result.push(CHARS[((triple >> 12) & 0x3F) as usize]);
        if chunk.len() > 1 {
            result.push(CHARS[((triple >> 6) & 0x3F) as usize]);
        } else {
            result.push(b'=');
        }
        if chunk.len() > 2 {
            result.push(CHARS[(triple & 0x3F) as usize]);
        } else {
            result.push(b'=');
        }
    }
    String::from_utf8(result).unwrap()
}
