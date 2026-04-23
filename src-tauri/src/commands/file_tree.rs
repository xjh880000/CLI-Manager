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
pub fn list_project_files(project_path: String) -> Result<FileTreePayload, String> {
    let dir_path = Path::new(&project_path);
    if !dir_path.is_dir() {
        return Err(format!("路径不存在: {}", project_path));
    }

    let name = dir_path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| project_path.clone());

    let children = build_tree(dir_path, 0, 8)?;

    Ok(FileTreePayload { name, children })
}

#[tauri::command]
pub fn read_file_content(file_path: String) -> Result<FileContentPayload, String> {
    let path = Path::new(&file_path);
    if !path.exists() {
        return Err(format!("文件不存在: {}", file_path));
    }

    let size = path.metadata().map(|m| m.len()).unwrap_or(0);

    // 检查是否是二进制文件（通过扩展名或尝试读取）
    let binary_extensions = ["exe", "dll", "so", "dylib", "bin", "png", "jpg", "jpeg", "gif", "ico", "pdf", "zip", "tar", "gz", "rar"];
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
    let is_binary = binary_extensions.contains(&ext) || size > 1024 * 1024; // > 1MB 视为大文件

    if is_binary {
        return Ok(FileContentPayload {
            path: file_path,
            content: format!("[二进制文件或大文件，大小: {} bytes]", size),
            size,
            is_binary: true,
        });
    }

    let content = fs::read_to_string(path).map_err(|e| format!("读取文件失败: {}", e))?;

    Ok(FileContentPayload {
        path: file_path,
        content,
        size,
        is_binary: false,
    })
}
