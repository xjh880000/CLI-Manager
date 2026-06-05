use log::{error, info, warn};
use std::io::ErrorKind;
use std::path::PathBuf;
use std::process::Command;

#[derive(serde::Deserialize)]
pub struct ExternalTab {
    pub cwd: Option<String>,
    pub title: String,
    pub startup_cmd: Option<String>,
    pub shell: Option<String>,
}

fn shell_exe(shell: &str) -> (&'static str, Option<&'static str>) {
    match shell {
        "cmd" => ("cmd", Some("/K")),
        "pwsh" => ("pwsh", Some("-NoExit")),
        "wsl" => ("wsl", None),
        "bash" => ("bash", None),
        _ => ("powershell", Some("-NoExit")),
    }
}

fn push_tab_args(args: &mut Vec<String>, tab: &ExternalTab) {
    args.push("new-tab".into());
    if let Some(cwd) = &tab.cwd {
        args.push("-d".into());
        args.push(cwd.clone());
    }
    args.push("--title".into());
    args.push(tab.title.clone());
    args.push("--suppressApplicationTitle".into());

    let shell_key = tab.shell.as_deref().unwrap_or("powershell");
    let (exe, no_exit_flag) = shell_exe(shell_key);

    if let Some(cmd) = &tab.startup_cmd {
        let cmd = cmd.trim();
        if !cmd.is_empty() {
            args.push(exe.into());
            if let Some(flag) = no_exit_flag {
                args.push(flag.into());
            }
            if shell_key == "cmd" {
                args.push(cmd.into());
            } else {
                args.push("-Command".into());
                args.push(cmd.into());
            }
            return;
        }
    }
    args.push(exe.into());
}

fn windows_terminal_candidates() -> Vec<PathBuf> {
    let mut candidates = vec![PathBuf::from("wt"), PathBuf::from("wt.exe")];
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        candidates.push(
            PathBuf::from(local_app_data)
                .join("Microsoft")
                .join("WindowsApps")
                .join("wt.exe"),
        );
    }
    candidates
}

fn spawn_windows_terminal(args: &[String]) -> Result<PathBuf, std::io::Error> {
    let candidates = windows_terminal_candidates();
    let mut last_err: Option<std::io::Error> = None;

    for candidate in candidates {
        match Command::new(&candidate).args(args).spawn() {
            Ok(_) => return Ok(candidate),
            Err(err) => {
                warn!("Failed to spawn {:?}: {}", candidate, err);
                last_err = Some(err);
            }
        }
    }

    Err(last_err.unwrap_or_else(|| {
        std::io::Error::new(
            ErrorKind::NotFound,
            "Windows Terminal executable (wt.exe) not found",
        )
    }))
}

#[tauri::command]
pub async fn open_windows_terminal(tabs: Vec<ExternalTab>) -> Result<(), String> {
    if tabs.is_empty() {
        return Ok(());
    }

    let mut args: Vec<String> = vec!["-w".into(), "0".into()];
    for (i, tab) in tabs.iter().enumerate() {
        if i > 0 {
            args.push(";".into());
        }
        push_tab_args(&mut args, &tab);
    }

    info!("open_windows_terminal: wt {}", args.join(" "));

    spawn_windows_terminal(&args).map_err(|e| {
        error!("Failed to open Windows Terminal: {}", e);
        if e.kind() == ErrorKind::NotFound {
            "Failed to open Windows Terminal: Windows Terminal (wt.exe) not found. Please install Windows Terminal or disable external terminal mode in Settings.".to_string()
        } else {
            format!("Failed to open Windows Terminal: {}", e)
        }
    })?;

    Ok(())
}

fn vscode_candidates() -> Vec<PathBuf> {
    let mut candidates = vec![
        PathBuf::from("code"),
        PathBuf::from("code.cmd"),
    ];

    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        candidates.push(
            PathBuf::from(&local_app_data)
                .join("Programs")
                .join("Microsoft VS Code")
                .join("bin")
                .join("code.cmd"),
        );
    }

    if let Ok(program_files) = std::env::var("ProgramFiles") {
        candidates.push(
            PathBuf::from(&program_files)
                .join("Microsoft VS Code")
                .join("bin")
                .join("code.cmd"),
        );
    }

    candidates
}

#[tauri::command]
pub async fn open_in_vscode(path: String) -> Result<(), String> {
    let path = PathBuf::from(&path);
    if !path.exists() {
        return Err(format!("Path does not exist: {}", path.display()));
    }

    info!("open_in_vscode: code {}", path.display());

    let path_arg = path.to_string_lossy().to_string();
    let mut last_err: Option<std::io::Error> = None;

    for candidate in vscode_candidates() {
        match Command::new(&candidate).arg(&path_arg).spawn() {
            Ok(_) => return Ok(()),
            Err(err) => {
                warn!("Failed to spawn {:?}: {}", candidate, err);
                last_err = Some(err);
            }
        }
    }

    let err = last_err.unwrap_or_else(|| {
        std::io::Error::new(ErrorKind::NotFound, "VSCode executable not found")
    });

    error!("Failed to open in VSCode: {}", err);
    Err("未找到 VSCode (code 命令). 请确保已安装 VSCode 并添加到系统 PATH, 或在 VSCode 中运行 'Shell Command: Install code command in PATH'".to_string())
}

#[tauri::command]
pub async fn open_in_explorer(path: String) -> Result<(), String> {
    let path = PathBuf::from(&path);
    if !path.exists() {
        return Err(format!("Path does not exist: {}", path.display()));
    }

    info!("open_in_explorer: explorer {}", path.display());

    #[cfg(target_os = "windows")]
    {
        Command::new("explorer")
            .arg(path.to_string_lossy().to_string())
            .spawn()
            .map_err(|e| {
                error!("Failed to open in Explorer: {}", e);
                format!("Failed to open in Explorer: {}", e)
            })?;
    }

    #[cfg(not(target_os = "windows"))]
    {
        Command::new("open")
            .arg(path.to_string_lossy().to_string())
            .spawn()
            .map_err(|e| {
                error!("Failed to open in Finder: {}", e);
                format!("Failed to open in Finder: {}", e)
            })?;
    }

    Ok(())
}
