import { invoke } from "@tauri-apps/api/core";
import { toast } from "sonner";
import { isTauri } from "./api";
import { logError } from "./logger";

export interface ExternalTab {
  cwd?: string;
  title: string;
  startupCmd?: string;
  shell?: string;
}

export async function openWindowsTerminal(tabs: ExternalTab[]) {
  if (!tabs.length) return;
  if (!isTauri()) {
    toast.info("Web 模式不支持打开系统终端，请在桌面应用中操作");
    return;
  }
  try {
    await invoke("open_windows_terminal", {
      tabs: tabs.map((t) => ({
        cwd: t.cwd ?? null,
        title: t.title,
        startup_cmd: t.startupCmd ?? null,
        shell: t.shell ?? null,
      })),
    });
  } catch (err) {
    const message = String(err);
    const isWindowsTerminalNotFound = /program notfound|wt\.exe\) not found|not found/i.test(message);
    toast.error("无法打开外部终端", {
      description: isWindowsTerminalNotFound
        ? "未找到 Windows Terminal (wt.exe). 请先安装 Windows Terminal, 或在设置中切换打开方式."
        : message,
    });
    logError("Failed to open Windows Terminal", err);
  }
}

export async function openInVSCode(path: string) {
  if (!path) return;
  if (!isTauri()) {
    toast.info("Web 模式不支持打开 VSCode，请在桌面应用中操作");
    return;
  }
  try {
    await invoke("open_in_vscode", { path });
  } catch (err) {
    const message = String(err);
    const isNotFound = /not found|不是内部或外部命令/i.test(message);
    toast.error("无法打开 VSCode", {
      description: isNotFound
        ? "未找到 VSCode (code 命令). 请确保已安装 VSCode 并添加到系统 PATH."
        : message,
    });
    logError("Failed to open in VSCode", err);
  }
}

export async function openInExplorer(path: string) {
  if (!path) return;
  if (!isTauri()) {
    toast.info("Web 模式不支持打开资源管理器，请在桌面应用中操作");
    return;
  }
  try {
    await invoke("open_in_explorer", { path });
  } catch (err) {
    toast.error("无法打开资源管理器", { description: String(err) });
    logError("Failed to open in Explorer", err);
  }
}
