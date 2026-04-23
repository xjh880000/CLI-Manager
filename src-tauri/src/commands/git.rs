use serde::Serialize;
use std::process::Command;

#[derive(Debug, Clone, Serialize)]
pub struct GitFileChange {
    pub path: String,
    pub status: String,
    pub additions: i32,
    pub deletions: i32,
}

#[derive(Debug, Clone, Serialize)]
pub struct GitStatusPayload {
    pub branch: Option<String>,
    pub files: Vec<GitFileChange>,
    pub is_git_repo: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct GitDiffPayload {
    pub file_path: String,
    pub diff: String,
}

fn run_git(project_path: &str, args: &[&str]) -> Result<String, String> {
    let output = Command::new("git")
        .args(args)
        .current_dir(project_path)
        .output()
        .map_err(|e| format!("Failed to execute git: {}", e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("git {} failed: {}", args.join(" "), stderr));
    }

    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

fn is_git_repo(project_path: &str) -> bool {
    Command::new("git")
        .args(["rev-parse", "--is-inside-work-tree"])
        .current_dir(project_path)
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

fn get_branch(project_path: &str) -> Option<String> {
    run_git(project_path, &["branch", "--show-current"])
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn parse_numstat(numstat_output: &str) -> Vec<(String, i32, i32)> {
    let mut results = Vec::new();
    for line in numstat_output.lines() {
        let parts: Vec<&str> = line.split('\t').collect();
        if parts.len() >= 3 {
            let additions = parts[0].parse::<i32>().unwrap_or(-1);
            let deletions = parts[1].parse::<i32>().unwrap_or(-1);
            let path = parts[2].to_string();
            results.push((path, additions, deletions));
        }
    }
    results
}

fn parse_status_code(status_char: &str) -> String {
    match status_char {
        "A" => "added".to_string(),
        "D" => "deleted".to_string(),
        "R" => "renamed".to_string(),
        "M" => "modified".to_string(),
        "C" => "copied".to_string(),
        "?" => "untracked".to_string(),
        _ => "modified".to_string(),
    }
}

#[tauri::command]
pub fn git_status(project_path: String) -> Result<GitStatusPayload, String> {
    if !is_git_repo(&project_path) {
        return Ok(GitStatusPayload {
            branch: None,
            files: Vec::new(),
            is_git_repo: false,
        });
    }

    let branch = get_branch(&project_path);

    let porcelain = run_git(&project_path, &["status", "--porcelain=v1"])?;

    let numstat_output = run_git(&project_path, &["diff", "--numstat"])?;

    let staged_numstat = run_git(&project_path, &["diff", "--cached", "--numstat"])?;

    let numstat_map: std::collections::HashMap<String, (i32, i32)> = parse_numstat(&numstat_output)
        .into_iter()
        .map(|(p, a, d)| (p, (a, d)))
        .collect();

    let staged_map: std::collections::HashMap<String, (i32, i32)> =
        parse_numstat(&staged_numstat)
            .into_iter()
            .map(|(p, a, d)| (p, (a, d)))
            .collect();

    let mut files = Vec::new();
    let mut seen = std::collections::HashSet::new();

    for line in porcelain.lines() {
        if line.is_empty() {
            continue;
        }

        let index_status = line.chars().nth(0).unwrap_or(' ').to_string();
        let worktree_status = line.chars().nth(1).unwrap_or(' ').to_string();
        let file_path = line[3..].trim().to_string();

        if seen.contains(&file_path) {
            continue;
        }
        seen.insert(file_path.clone());

        let status = if index_status == "?" {
            "untracked".to_string()
        } else if index_status == "A" || worktree_status == "A" {
            "added".to_string()
        } else if index_status == "D" || worktree_status == "D" {
            "deleted".to_string()
        } else if index_status == "R" || worktree_status == "R" {
            "renamed".to_string()
        } else {
            "modified".to_string()
        };

        let (additions, deletions) = numstat_map
            .get(&file_path)
            .or_else(|| staged_map.get(&file_path))
            .copied()
            .unwrap_or((0, 0));

        files.push(GitFileChange {
            path: file_path,
            status,
            additions,
            deletions,
        });
    }

    Ok(GitStatusPayload {
        branch,
        files,
        is_git_repo: true,
    })
}

#[tauri::command]
pub fn git_diff(project_path: String, file_path: String) -> Result<GitDiffPayload, String> {
    let diff = run_git(&project_path, &["diff", "--", &file_path])?;

    let diff = if diff.is_empty() {
        run_git(&project_path, &["diff", "--cached", "--", &file_path])?
    } else {
        diff
    };

    let diff = if diff.is_empty() {
        run_git(&project_path, &["diff", "HEAD", "--", &file_path])?
    } else {
        diff
    };

    Ok(GitDiffPayload { file_path, diff })
}
