import { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { terminalWrite, terminalResize, onPtyOutput, saveLastTermSize, isTauri } from "../lib/api";
import { applyImeCompositionFix } from "../lib/imeCompositionFix";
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

  // ===== 尺寸控制权（owner） =====
  // 一个 PTY 进程只有一个宽度：谁改了，所有端都得跟着变。所以只有「创建这个终端的端」
  // 有权按自己屏幕改宽度；另一端必须"照抄"列数，绝不反向写 PTY —— 否则桌面端正在看的
  // Claude Code 会被手机宽度重画，而桌面画面仍按宽列渲染 → 满屏叠字且永不自愈（实测）。
  const myEnd = isTauri() ? "desktop" : "web";
  const owner = useTerminalStore(
    (state) =>
      state.sessions.find((x) => x.id === sessionId)?.owner ??
      state.panelSessions.find((x) => x.id === sessionId)?.owner
  );
  const follower = !!owner && owner !== myEnd;
  const followerRef = useRef(follower);
  followerRef.current = follower;
  /** 后端广播的进程真实尺寸：follower 端把 xterm 调成这个尺寸（不改 PTY）。 */
  const procSize = useTerminalStore((state) => state.sessionSizes[sessionId]);
  const takeOverSession = useTerminalStore((state) => state.takeOverSession);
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
  // 容器不可见（display:none 非活跃 tab）时的重试计数
  const fitRetryRef = useRef(0);
  // cellWidth 未就绪导致 fit 算出不合理 cols 时的重试计数（与上面分开，
  // 避免 display:none 阶段把计数耗尽后 cols 重试额度不够）
  const fitBadColsRetryRef = useRef(0);
  // 最近一次合理的 cols/rows：fit 算出异常小值时立即把前端回滚到这里，
  // 防止 xterm 前端按窄列 wrap 已有内容（Claude Code 输出堆成每词一行）
  const lastGoodDimsRef = useRef<{ cols: number; rows: number } | null>(null);
  // cellWidth 是否已就绪：canvas 首帧渲染后（onRender 触发）cellWidth 才可信。
  // 未就绪时 fit 算出的"中间错误值"（容器宽但 cols 偏小 15~40）能通过 w/18 校验
  // 写入 PTY → 每词一行。门控：就绪前不 fit 不写 PTY。
  const cellReadyRef = useRef(false);

  // 鲁棒 fit：容器不可见（display:none 的非活跃 tab / 浏览器加载时布局未完成宽为 0）
  // 时跳过并少量重试，避免 FitAddon 在 0 宽容器上算出 cols=2 写入 PTY，
  // 导致 Claude Code 等程序按极小列宽排版（每词一行）。
  // 容器变可见后由 ResizeObserver / isActive 切换再次触发正确 fit。
  //
  // ⚠️ 重点：cellWidth（字符宽）在 xterm canvas 首次渲染前未就绪，fit 会算出
  // "容器明明很宽、cols 却很小"的中间错误值（如 15~40 列）——它不小到触发 <10
  // 的旧重试，也没有被 onResize 过滤，于是直接写进 PTY，之后容器尺寸不变、
  // ResizeObserver 不触发 → 终端一直按小列排版（表现：用户打开 F12 改变窗口
  // 尺寸，触发重算才恢复正常）。这里用"cols×字符宽应接近容器宽"的动态阈值
  // 判断异常并重试，直到 cellWidth 就绪。
  const safeFit = (force = false) => {
    const container = containerRef.current;
    const fitAddon = fitAddonRef.current;
    const terminal = terminalRef.current;
    if (!container || !fitAddon || !terminal) return;
    // follower 端不 fit：fit 会按手机屏幕算列数，一旦写进 PTY 就把对方画面改坏。
    // 它只需要把 xterm 调成进程真实尺寸（见下方 procSize effect）。
    if (followerRef.current) return;
    const w = container.offsetWidth;
    const h = container.offsetHeight;
    // cellWidth 未就绪（canvas 首帧未渲染，display:none 挂载 / 字体未加载）：
    // fit 会算出"容器宽但 cols 偏小"的中间错误值（如 250px 容器算出 14 列），
    // 且 fit() 内部会触发 onResize —— 一旦这个值通过校验写入 PTY 就是每词一行。
    // 干脆不 fit，只少量重试；等 canvas 首帧渲染（onRender → cellReadyRef=true）后
    // 再真正 fit（此时 cellWidth 可信，一次算对）。
    if (!cellReadyRef.current) {
      if (fitBadColsRetryRef.current < 12) {
        fitBadColsRetryRef.current++;
        setTimeout(() => safeFit(true), 200);
      }
      return;
    }
    // 容器不可见（display:none 非活跃 tab / 布局未完成宽高为 0）：
    // 跳过 fit 保留当前 cols，稍后重试。此计数只统计"不可见"，与 cols 异常分开。
    if (w <= 0 || h <= 0) {
      if (fitRetryRef.current < 10) {
        fitRetryRef.current++;
        setTimeout(() => safeFit(force), 150);
      }
      return;
    }
    // 容器可见但过窄（<200px 或高 <80px）：可能布局未稳定 / 面板折叠瞬间，
    // 此时 fit 算出的 cols 本就偏小且容易继续错下去。跳过 fit 保留当前 cols，
    // 由 ResizeObserver / onRender / 重试在尺寸稳定后再正确 fit。
    if (w < 200 || h < 80) {
      if (fitRetryRef.current < 10) {
        fitRetryRef.current++;
        setTimeout(() => safeFit(true), 150);
      }
      return;
    }
    fitAddon.fit();
    const dims = fitAddon.proposeDimensions();
    if (dims) {
      // 合理性校验：cellWidth 未就绪时 fit 会算出"容器宽但 cols 明显偏小"的中间错误值
      // （15~40 甚至 2）。14px Cascadia 每字符约 8.4px，行高 1.2 → 每行约 20px；
      // 按每字符 ~12px 估容量的下限（真实 ~8.4px，留 30% 余量，cellWidth 就绪时不会误拦）：
      // 低于它说明 cellWidth 未就绪（如 250px 容器正确 29 列、错误值 14 列 < 20 拦截）。
      const minCols = Math.floor(w / 12);
      const minRows = Math.floor(h / 32);
      if (dims.cols < Math.min(minCols, 20) || dims.rows < Math.min(minRows, 8)) {
        // 关键：fit() 已经改坏了 xterm 前端 cols（即使不写 PTY，前端也按窄列 wrap
        // 已有输出导致每词一行）。立即把前端回滚到最近一次合理尺寸，避免显示堆叠。
        if (lastGoodDimsRef.current) {
          terminal.resize(lastGoodDimsRef.current.cols, lastGoodDimsRef.current.rows);
        }
        if (fitBadColsRetryRef.current < 12) {
          fitBadColsRetryRef.current++;
          setTimeout(() => safeFit(true), 250);
        }
        return;
      }
      lastGoodDimsRef.current = { cols: dims.cols, rows: dims.rows };
      fitBadColsRetryRef.current = 0;
      // 记忆尺寸：下次新建 PTY 直接以此出生，避免创建后 resize 触发重绘（光标跳第二行）
      saveLastTermSize(dims.cols, dims.rows);
    }
    fitRetryRef.current = 0;
  };

  const scheduleFit = (force = false) => {
    if (fitRafRef.current !== null) {
      cancelAnimationFrame(fitRafRef.current);
    }
    fitRafRef.current = requestAnimationFrame(() => {
      fitRafRef.current = null;
      const container = containerRef.current;
      if (!container) return;
      if (!force && (!isActiveRef.current || isComposingRef.current)) return;
      safeFit();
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

  // follower 端：把 xterm 调成进程真实尺寸（照抄），不改 PTY。
  // 屏幕比进程窄时内容横向可滚动（不缩放字体，避免文字小到看不清）。
  useEffect(() => {
    if (!follower || !procSize) return;
    const term = terminalRef.current;
    if (!term) return;
    try {
      term.resize(procSize.cols, procSize.rows);
    } catch {
      /* xterm 尚未就绪，等下一次广播 */
    }
  }, [follower, procSize]);

  // 接管 / 被接管后重新排版：变成 owner 时按本机屏幕 fit 一次；变成 follower 时照抄尺寸。
  useEffect(() => {
    if (follower) return;
    scheduleFit(true);
  }, [follower]);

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
    // 输入法组合跟随光标修复：AI 生成时终端不停重绘会把组合文字/候选窗拽着满屏跳。
    // 锚定「最后稳定停留 ≥800ms 的光标格」+ 一次组合只定位一次（详见 lib/imeCompositionFix.ts）
    applyImeCompositionFix(terminal);

    // 注意：minimumContrastRatio 仅 Canvas 渲染器支持，WebGL 不支持
    // 因此不使用 WebGL Addon，改用默认 Canvas 渲染器以保证文字始终可读

    terminalRef.current = terminal;
    fitAddonRef.current = fitAddon;
    safeFit(true);
    terminal.focus();

    // cellWidth 就绪的可靠信号：canvas 首次渲染后 onRender 触发，此时 fit 才能算出正确 cols。
    // display:none（非活跃 tab）挂载时 canvas 不渲染 → onRender 不触发 → cellReadyRef 保持
    // false → safeFit 不 fit、onResize 不写 PTY（PTY 保持创建时默认 80 列，不会每词一行）；
    // 切 tab 变可见后首次渲染触发 → cellReadyRef=true → 立即做一次正确 fit。首次渲染后再靠
    // ResizeObserver / safeFit 重试链兜底。
    const renderDisposable = terminal.onRender(() => {
      if (!cellReadyRef.current) {
        cellReadyRef.current = true;
        scheduleFit(true);
      }
    });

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

    // ===== local echo（仅 web 远程场景启用）=====
    // 桌面本地 PTY 回显 <10ms 无需此机制；web 走 frp 链路 RTT 300ms+，等回显打字像卡顿。
    // 原理：可打印文本本地立即显示（term.write）并记入 echoBuf，PTY 回显到达时按前缀
    // 消费去重（bash 逐字符回显正好对上）；TUI 自绘（Claude Code 重绘含 \x1b）覆盖本地
    // echo，清空不暂停；2s 内完全无回显（stty -echo 密码场景）自动暂停防明文泄漏。
    const isWebRemote = !isTauri();
    let echoBuf = "";
    let echoSuspended = false;
    let echoTimer: ReturnType<typeof setTimeout> | null = null;
    const armEchoCheck = () => {
      if (echoTimer !== null) clearTimeout(echoTimer);
      echoTimer = setTimeout(() => {
        if (echoBuf.length > 0) {
          echoSuspended = true;
          echoBuf = "";
          logWarn("[echo] local echo suspended (2s 内 PTY 回显未消费本地字符，疑似 stty -echo/密码场景)");
        }
      }, 2000);
    };

    terminal.onData((data) => {
      terminalWrite(sessionId, data).catch((err) => reportPtyWriteError("onData", err));

      // local echo：可打印文本（英文单键 / 中文 IME 上屏 / 短粘贴 ≤32 字符）本地即时显示；
      // 控制序列/回车/退格交给 PTY 回显处理，避免画错光标或双删。
      if (isWebRemote) {
        if (data.startsWith("\x1b")) {
          echoBuf = "";
        } else if (data === "\r") {
          echoBuf = "";
          echoSuspended = false; // 提交新命令 → 回显模式恢复
        } else if (data === "\x7f" || data === "\b") {
          // 退格不画屏（bash 会回显退格序列），只从 echoBuf 弹出最后一个码点
          const arr = Array.from(echoBuf);
          arr.pop();
          echoBuf = arr.join("");
          if (!echoSuspended) armEchoCheck();
        } else if (!echoSuspended) {
          const hasControl = /[\x00-\x1f\x7f]/.test(data);
          if (!hasControl && data.length <= 32) {
            terminal.write(data);
            echoBuf += data;
            armEchoCheck();
          } else {
            echoBuf = "";
          }
        }
      }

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
      // follower 端：画面尺寸是"照抄"来的，绝不能反向写 PTY（会把 owner 端画面改坏）
      if (followerRef.current) return;
      // cellWidth 未就绪（canvas 首帧未渲染）期间 fit 算出的 cols 不可信：
      // 一律拦截不写 PTY（写进去就是每词一行）。等 onRender 首帧后再放行。
      if (!cellReadyRef.current) {
        logWarn("Ignoring PTY resize before cellWidth ready", { sessionId, cols, rows });
        return;
      }
      // 过滤极端尺寸：FitAddon 在不可见容器上会算出 10x5 级垃圾值，写入 PTY 会破坏终端排版
      // （实测踩坑：cols<10 拦不住正好等于 10x5 的不可见容器结果，收紧到 20x4）
      if (cols < 20 || rows < 4) {
        logWarn("Ignoring tiny PTY resize", { sessionId, cols, rows });
        return;
      }
      // cellWidth 未就绪时 fit 可能算出"容器宽但 cols 偏小"的中间错误值（15~40），
      // 只过滤 <10 拦不住 → 写入 PTY 导致每词一行。按容器宽度动态校验（每字符 ~12px，
      // 真实 ~8.4px 留余量），异常则不发送、并触发延迟重试。
      const cw = containerRef.current?.offsetWidth ?? 0;
      if (cw > 200 && cols < Math.floor(cw / 12)) {
        logWarn("Ignoring implausible PTY resize (cols too small for container)", { sessionId, cols, rows, cw });
        setTimeout(() => safeFit(true), 200);
        return;
      }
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
      let combined = queue.join("");
      queue.length = 0;

      // local echo 去重（仅 web 远程）：消费回显中与本地乐观回显重复的前缀
      if (isWebRemote && echoBuf.length > 0) {
        let i = 0;
        while (i < combined.length && echoBuf.length > 0 && combined[i] === echoBuf[0]) {
          i++;
          echoBuf = echoBuf.slice(1);
        }
        if (i > 0) combined = combined.slice(i);
        if (echoBuf.length > 0) {
          if (combined.includes("\x1b")) {
            // TUI 自绘模式（Claude Code/vim）：回显是整行重绘 escape 序列而非原样字符，
            // 本地 echo 会被重绘覆盖（不双显）。清空并取消暂停计时——否则 2s 超时会误判
            // "无回显"暂停 local echo，之后每击一键都等 PTY 回显（打字卡）。
            echoBuf = "";
            if (echoTimer !== null) {
              clearTimeout(echoTimer);
              echoTimer = null;
            }
          } else {
            armEchoCheck();
          }
        } else if (echoTimer !== null) {
          clearTimeout(echoTimer);
          echoTimer = null;
        }
      }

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
    // 手机软键盘的回车键显示成「发送」而不是换行图标（只是一点提示，不影响按键行为）
    textarea?.setAttribute("enterkeyhint", "send");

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

    // 触摸滚动（手机 web）：xterm 的触摸落点在 canvas 绘制层，可滚动的 .xterm-viewport
    // 收不到触摸（桌面靠滚轮事件由 xterm 转发）。这里手动把 touchmove 位移换算成
    // viewport.scrollTop；全屏 TUI（vim/htop，alt buffer）没有 scrollback 可滚，
    // 把滑动转成方向键发给程序。
    // ⚠️ 不能用 CSS z-index 把 viewport 提到 canvas 之上 —— xterm 会把主题背景色画在
    // viewport 上，提上去整个终端被遮成黑屏（踩过坑）。
    let touchLastY: number | null = null;
    const getViewportEl = () => containerRef.current?.querySelector<HTMLElement>(".xterm-viewport") ?? null;
    const handleTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 1) touchLastY = e.touches[0].clientY;
      // [触摸诊断] 定位手指滚动失效断点：事件是否到达容器 / 命中了哪层元素 /
      // 滚动容器是否存在及可滚高度 / 当前 buffer 类型
      const t = e.target as HTMLElement | null;
      const vp0 = getViewportEl();
      logWarn("[touch] start", {
        target: (t?.className ?? "").toString().slice(0, 50),
        bufType: terminal.buffer.active.type,
        vpFound: !!vp0,
        vpClientH: vp0?.clientHeight ?? -1,
        vpScrollH: vp0?.scrollHeight ?? -1,
        cw: containerRef.current?.offsetWidth ?? 0,
      });
    };
    const handleTouchMove = (e: TouchEvent) => {
      if (touchLastY === null || e.touches.length !== 1) return;
      const y = e.touches[0].clientY;
      const dy = y - touchLastY;
      touchLastY = y;
      if (dy === 0) return;
      if (terminal.buffer.active.type === "alternate") {
        // 全屏 TUI：无 scrollback 可滚，滑动转方向键发给程序
        const lines = Math.trunc(-dy / 17);
        if (lines === 0) return;
        e.preventDefault();
        logWarn("[touch] alt-buffer → arrow keys", { dy, lines });
        const seq = lines > 0 ? "\x1b[B".repeat(Math.min(lines, 10)) : "\x1b[A".repeat(Math.min(-lines, 10));
        terminalWrite(sessionId, seq).catch(() => {});
        return;
      }
      // 主 buffer：把手指位移合成为 WheelEvent 交给 xterm 原生滚轮逻辑处理。
      // ⚠️ 不能直接操作 .xterm-viewport.scrollTop —— 实测（用户 [touch] 日志）
      // vpScrollH===vpClientH 时 scrollTop 设置被拒(applied:false)，但同一时刻
      // 鼠标滚轮却能滚动：xterm 滚轮走软件滚动路径不依赖 scroll-area 高度同步。
      // 合成滚轮与真滚轮 100% 同路径：方向/幅度/边界全由 xterm 处理。
      e.preventDefault(); // 阻止页面级手势干扰
      const wheelTarget =
        (terminal.textarea?.parentElement as HTMLElement | null) ?? containerRef.current;
      if (!wheelTarget) return;
      // 手指上滑 dy<0 = 滚轮向下(deltaY>0) = 看更新的输出；下滑反之
      wheelTarget.dispatchEvent(
        new WheelEvent("wheel", { deltaY: -dy, bubbles: true, cancelable: true })
      );
      logWarn("[touch] synthesized wheel", { dy, wheelDeltaY: -dy });
    };
    const handleTouchEnd = () => {
      touchLastY = null;
    };
    containerRef.current.addEventListener("touchstart", handleTouchStart, { passive: true });
    containerRef.current.addEventListener("touchmove", handleTouchMove, { passive: false });
    containerRef.current.addEventListener("touchend", handleTouchEnd, { passive: true });

    // 挂载后延迟补 fit：cellWidth/字体在首次渲染后才就绪，首次 safeFit 可能算出错误 cols，
    // 延迟补几次确保 fit 在就绪后执行（F12 打开能恢复也说明"容器尺寸不变化就不重算"）。
    const raf1 = requestAnimationFrame(() => safeFit(true));
    const t1 = window.setTimeout(() => safeFit(true), 250);
    const t2 = window.setTimeout(() => safeFit(true), 800);
    // 确定性尺寸兜底：不依赖 onResize 事件链（事件可能因门控/时序静默丢失，实测出现过
    // PTY 停留在出生窄尺寸、Claude Code 永远按窄宽度渲染的情况）。挂载 1.2s 后主动
    // 读一次 fit 结果并强制推送 PTY——幂等操作，尺寸相同后端 clamp 后无副作用。
    // 确定性尺寸兜底：不依赖 onResize 事件链（事件可能因门控/时序静默丢失，实测出现过
    // PTY 停留在出生窄尺寸、Claude Code 永远按窄宽度渲染的情况）。
    // ⚠️ 容器不可见（display:none 的后台 tab）时宽高为 0，fit 会算出 10x5 级别的
    // 垃圾值——绝不能推送，否则把 PTY 的正常尺寸改坏（实测踩坑：所有后台会话
    // 被 1.2s 兜底推成 10x5，表现为"历史会话全是窄条渲染"）。
    // 后台 tab 不放弃：每秒复查一次，最长约 30s，一旦可见立即推送正确尺寸
    // （切 tab 自愈不能只依赖 ResizeObserver/onRender 事件链，那条链实证会静默失效）。
    let forceResizeAttempts = 0;
    const tryForceResize = () => {
      if (disposed) return;
      if (followerRef.current) return;
      try {
        const cw = containerRef.current?.offsetWidth ?? 0;
        const ch = containerRef.current?.offsetHeight ?? 0;
        if (cw < 200 || ch < 80) {
          if (++forceResizeAttempts <= 30) {
            window.setTimeout(tryForceResize, 1000);
          } else {
            logWarn("[term] force-resize gave up (container never visible)", { sessionId });
          }
          return;
        }
        const d = fitAddon.proposeDimensions();
        if (d && d.cols >= 10 && d.rows >= 2 && !(cw > 200 && d.cols < Math.floor(cw / 12))) {
          terminalResize(sessionId, d.cols, d.rows)
            .then(() => logWarn("[term] force-resize pushed", { sessionId, cols: d.cols, rows: d.rows }))
            .catch((err) => logWarn("[term] force-resize failed", { sessionId, err: String(err) }));
        } else {
          logWarn("[term] force-resize skipped (implausible dims)", { sessionId, dims: d, cw });
        }
      } catch {
        /* ignore */
      }
    };
    const t3 = window.setTimeout(tryForceResize, 1200);

    // Initial resize sync（仅当容器可见且算出合理尺寸；极端值说明时机不对，跳过由重试处理）
    const dims = followerRef.current ? null : fitAddon.proposeDimensions();
    if (dims && dims.cols >= 10 && dims.rows >= 2) {
      const cw = containerRef.current?.offsetWidth ?? 0;
      if (!(cw > 200 && dims.cols < Math.floor(cw / 18))) {
        terminalResize(sessionId, dims.cols, dims.rows).catch((err) => {
          logError("Initial PTY resize failed in XTermTerminal", { sessionId, dims, err });
        });
      }
    }

    return () => {
      // Signal to the async listen().then() that we've cleaned up
      disposed = true;
      textarea?.removeEventListener("compositionstart", onCompositionStart);
      textarea?.removeEventListener("compositionend", onCompositionEnd);
      containerRef.current?.removeEventListener("touchstart", handleTouchStart);
      containerRef.current?.removeEventListener("touchmove", handleTouchMove);
      containerRef.current?.removeEventListener("touchend", handleTouchEnd);
      if (echoTimer !== null) clearTimeout(echoTimer);
      resizeObserver.disconnect();
      if (fitRafRef.current !== null) {
        cancelAnimationFrame(fitRafRef.current);
        fitRafRef.current = null;
      }
      if (raf1 !== null) cancelAnimationFrame(raf1);
      if (t1 !== null) clearTimeout(t1);
      if (t2 !== null) clearTimeout(t2);
      if (t3 !== null) clearTimeout(t3);
      if (outputRafRef.current !== null) {
        cancelAnimationFrame(outputRafRef.current);
        outputRafRef.current = null;
      }
      outputQueueRef.current.length = 0;
      unlisten?.();
      renderDisposable.dispose();
      terminal.dispose();
      terminalRef.current = null;
      fitAddonRef.current = null;
    };
  }, [sessionId, fontSize, fontFamily]);

  return (
    <div className="relative w-full h-full">
      <div
        ref={containerRef}
        className={`w-full h-full ui-term-viewport${follower ? " ui-term-follower" : ""}`}
        style={{ backgroundColor: getTerminalBackground(terminalThemeName, resolvedTheme, lightThemePalette, darkThemePalette) }}
      />
      {follower && (
        <div className="ui-term-owner-bar">
          <span>
            尺寸由{owner === "web" ? "网页端" : "桌面端"}控制 · 本端只同步内容
          </span>
          <button
            type="button"
            onClick={() => {
              void takeOverSession(sessionId)
                .then(() => toast.success("已接管，终端将按本机屏幕重新排版"))
                .catch((err) => toast.error("接管失败", { description: String(err) }));
            }}
          >
            按我的屏幕显示
          </button>
        </div>
      )}
    </div>
  );
}
