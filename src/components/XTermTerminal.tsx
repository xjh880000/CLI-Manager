import { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { terminalWrite, terminalResize, onPtyOutput } from "../lib/api";
import { getTerminalTheme, getTerminalBackground } from "../lib/terminalThemes";
import { useCommandHistoryStore } from "../stores/commandHistoryStore";
import { useTerminalStore } from "../stores/terminalStore";
import type { LightThemePalette, DarkThemePalette } from "../stores/settingsStore";
import { toast } from "sonner";
import { logError, logWarn } from "../lib/logger";

interface Props {
  sessionId: string;
  isActive?: boolean;
  fontSize?: number;
  fontFamily?: string;
  resolvedTheme?: "dark" | "light";
  terminalThemeName?: string;
  lightThemePalette?: LightThemePalette;
  darkThemePalette?: DarkThemePalette;
}

export function XTermTerminal({ sessionId, isActive = true, fontSize = 14, fontFamily = "Cascadia Code, Consolas, monospace", resolvedTheme = "dark", terminalThemeName = "auto", lightThemePalette = "warm-paper", darkThemePalette = "night-indigo" }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const inputBuffer = useRef("");
  const fitRafRef = useRef<number | null>(null);
  const isComposingRef = useRef(false);
  const isActiveRef = useRef(isActive);
  const lastObservedSizeRef = useRef<{ width: number; height: number } | null>(null);
  // PTY output batching
  const outputQueueRef = useRef<string[]>([]);
  const outputRafRef = useRef<number | null>(null);

  const scheduleFit = (force = false) => {
    if (fitRafRef.current !== null) {
      cancelAnimationFrame(fitRafRef.current);
    }
    fitRafRef.current = requestAnimationFrame(() => {
      fitRafRef.current = null;
      const container = containerRef.current;
      const fitAddon = fitAddonRef.current;
      if (!container || !fitAddon) return;
      if (!force && (!isActiveRef.current || isComposingRef.current)) return;
      if (container.offsetWidth <= 0 || container.offsetHeight <= 0) return;
      fitAddon.fit();
    });
  };

  const reportPtyWriteError = (stage: string, err: unknown) => {
    const msg = String(err);
    // 关闭标签时的 session not found 是预期行为，不弹 toast
    if (/not found/i.test(msg) || /not exist/i.test(msg) || /closed/i.test(msg)) {
      logWarn("PTY write skipped (session gone)", { sessionId, stage, err: msg });
      return;
    }
    toast.error("终端写入失败", { description: msg });
    logError("PTY write failed in XTermTerminal", { sessionId, stage, err });
  };

  // Update theme when resolvedTheme or terminalThemeName changes (without recreating terminal)
  useEffect(() => {
    if (terminalRef.current) {
      terminalRef.current.options.theme = getTerminalTheme(terminalThemeName, resolvedTheme, lightThemePalette, darkThemePalette);
    }
  }, [resolvedTheme, terminalThemeName, lightThemePalette, darkThemePalette]);

  // Refit terminal when tab becomes active
  useEffect(() => {
    isActiveRef.current = isActive;
    if (isActive && fitAddonRef.current && containerRef.current) {
      // Wait one frame to ensure display:block has taken effect and layout is stable.
      scheduleFit(true);
      terminalRef.current?.focus();
    }
  }, [isActive]);

  useEffect(() => {
    if (!containerRef.current) return;

    const terminal = new Terminal({
      cols: 80,
      rows: 24,
      cursorBlink: true,
      cursorStyle: "block",
      fontSize,
      fontFamily,
      // 行高：Cascadia Code 行距偏紧，默认 1.0 会"堆在一起"；1.2 更舒适清晰
      lineHeight: 1.2,
      scrollback: 1000,
      // 自动增强低对比度文字（如 Claude Code 的浅灰色预览内容），确保 ≥ 4.5:1
      minimumContrastRatio: 4.5,
      theme: getTerminalTheme(terminalThemeName, resolvedTheme, lightThemePalette, darkThemePalette),
    });

    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    terminal.open(containerRef.current);

    // 注意：minimumContrastRatio 仅 Canvas 渲染器支持，WebGL 不支持
    // 因此不使用 WebGL Addon，改用默认 Canvas 渲染器以保证文字始终可读

    fitAddon.fit();
    terminalRef.current = terminal;
    fitAddonRef.current = fitAddon;
    terminal.focus();

    const copySelection = async () => {
      const selection = terminal.getSelection();
      if (!selection) return;
      try {
        await navigator.clipboard.writeText(selection);
      } catch {
        const textarea = document.createElement("textarea");
        textarea.value = selection;
        textarea.setAttribute("readonly", "true");
        textarea.style.position = "fixed";
        textarea.style.opacity = "0";
        document.body.appendChild(textarea);
        textarea.select();
        try {
          document.execCommand("copy");
        } finally {
          document.body.removeChild(textarea);
        }
      }
    };

    terminal.attachCustomKeyEventHandler((e) => {
      if (e.type !== "keydown" || !e.ctrlKey || e.shiftKey || e.altKey || e.metaKey) return true;
      const key = e.key.toLowerCase();
      if (key === "c" && terminal.hasSelection()) {
        e.preventDefault();
        void copySelection();
        terminal.clearSelection();
        return false;
      }
      if (key === "v") {
        e.preventDefault();
        navigator.clipboard.readText().then((text) => {
          if (text) {
            terminalWrite(sessionId, text).catch((err) => reportPtyWriteError("paste", err));
            inputBuffer.current += text;
          }
        }).catch((err) => {
          logError("Failed to read clipboard text", { sessionId, err });
        });
        return false;
      }
      return true;
    });

    // Forward keyboard input to PTY and record command history
    const addCommand = useCommandHistoryStore.getState().addCommand;
    const getProjectId = () => useTerminalStore.getState().sessions.find((s) => s.id === sessionId)?.projectId ?? null;

    terminal.onData((data) => {
      terminalWrite(sessionId, data).catch((err) => reportPtyWriteError("onData", err));

      if (data === "\r") {
        const cmd = inputBuffer.current;
        if (cmd.trim()) {
          addCommand(getProjectId(), cmd);
        }
        inputBuffer.current = "";
      } else if (data === "\x7f" || data === "\b") {
        inputBuffer.current = inputBuffer.current.slice(0, -1);
      } else if (data.length === 1 && data.charCodeAt(0) >= 32) {
        inputBuffer.current += data;
      } else if (data.length > 1 && !data.startsWith("\x1b")) {
        // Pasted text
        inputBuffer.current += data;
      }
    });

    // Sync resize to PTY
    terminal.onResize(({ cols, rows }) => {
      terminalResize(sessionId, cols, rows).catch((err) => {
        logError("PTY resize failed in XTermTerminal", { sessionId, cols, rows, err });
      });
    });

    // Listen for PTY output (Base64 encoded to preserve control characters)
    // Batch output using requestAnimationFrame for better performance
    const flushOutput = () => {
      outputRafRef.current = null;
      const queue = outputQueueRef.current;
      if (queue.length === 0) return;

      // Combine all queued chunks into a single write
      const combined = queue.join("");
      queue.length = 0;
      terminal.write(combined);
    };

    let unlisten: (() => void) | null = null;
    let disposed = false;
    // 流式 UTF-8 解码：输出块按 4096 字节切分，多字节字符可能跨块，
    // 流式解码保证跨块不乱码（每块独立 decode 会显示 �）。
    const decoder = new TextDecoder("utf-8");
    onPtyOutput(sessionId, (base64) => {
      // StrictMode: cleanup may have run before listen resolved — skip stale events
      if (disposed) return;
      // Decode Base64 to Uint8Array, then decode UTF-8 for xterm.js
      const binaryString = atob(base64);
      const bytes = Uint8Array.from(binaryString, (c) => c.charCodeAt(0));
      const text = decoder.decode(bytes, { stream: true });

      // Add to queue and schedule flush
      outputQueueRef.current.push(text);
      if (outputRafRef.current === null) {
        outputRafRef.current = requestAnimationFrame(flushOutput);
      }
    }).then((fn) => {
      if (disposed) {
        // Cleanup already ran — remove listener immediately
        fn();
      } else {
        unlisten = fn;
      }
    });

    const textarea = containerRef.current.querySelector(".xterm-helper-textarea") as HTMLTextAreaElement | null;

    const onCompositionStart = () => {
      isComposingRef.current = true;
    };
    const onCompositionEnd = () => {
      isComposingRef.current = false;
      scheduleFit(true);
    };

    textarea?.addEventListener("compositionstart", onCompositionStart);
    textarea?.addEventListener("compositionend", onCompositionEnd);

    // Resize observer — skip fit when container is hidden or IME composition is active.
    const resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const width = Math.round(entry.contentRect.width);
      const height = Math.round(entry.contentRect.height);
      const lastSize = lastObservedSizeRef.current;
      if (lastSize && Math.abs(lastSize.width - width) < 2 && Math.abs(lastSize.height - height) < 2) {
        return;
      }
      lastObservedSizeRef.current = { width, height };
      scheduleFit();
    });
    resizeObserver.observe(containerRef.current);

    // Initial resize sync
    const dims = fitAddon.proposeDimensions();
    if (dims) {
      terminalResize(sessionId, dims.cols, dims.rows).catch((err) => {
        logError("Initial PTY resize failed in XTermTerminal", { sessionId, dims, err });
      });
    }

    return () => {
      // Signal to the async listen().then() that we've cleaned up
      disposed = true;
      textarea?.removeEventListener("compositionstart", onCompositionStart);
      textarea?.removeEventListener("compositionend", onCompositionEnd);
      resizeObserver.disconnect();
      if (fitRafRef.current !== null) {
        cancelAnimationFrame(fitRafRef.current);
        fitRafRef.current = null;
      }
      if (outputRafRef.current !== null) {
        cancelAnimationFrame(outputRafRef.current);
        outputRafRef.current = null;
      }
      outputQueueRef.current.length = 0;
      unlisten?.();
      terminal.dispose();
      terminalRef.current = null;
      fitAddonRef.current = null;
    };
  }, [sessionId, fontSize, fontFamily]);

  return (
    <div
      ref={containerRef}
      className="w-full h-full"
      style={{ backgroundColor: getTerminalBackground(terminalThemeName, resolvedTheme, lightThemePalette, darkThemePalette) }}
    />
  );
}
