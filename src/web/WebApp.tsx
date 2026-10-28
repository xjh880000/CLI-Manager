/**
 * Web 模式前端（Phase 1 终端闭环）。
 * 浏览器/手机访问 http://127.0.0.1:17999（或局域网地址）时挂载本组件，
 * 提供：项目列表 → 一键开终端（xterm.js + WebSocket）、多终端标签、退出登录。
 * 桌面模式不渲染本组件（main.tsx 按 isTauri() 分流）。
 */
import { useEffect, useRef, useState } from "react";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { terminalCreate, terminalWrite, terminalResize, terminalClose, onPtyOutput, saveLastTermSize } from "../lib/api";
import { applyImeCompositionFix } from "../lib/imeCompositionFix";
import { logWarn } from "../lib/logger";
import "../App.css";
import "./web.css";

interface WebProject {
  id: string;
  name: string;
  path: string;
  cli_tool: string;
  shell: string;
  group_name: string;
  startup_cmd: string;
  env_vars: string;
  updated_at: string;
}

interface WebSession {
  id: string;
  projectName: string;
  cwd?: string;
  shell?: string;
}

/** 单个终端视图：xterm.js + PTY 输出订阅。 */
function WebTerminal({ session }: { session: WebSession }) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const term = new XTerm({
      cols: 80,
      rows: 24,
      cursorBlink: true,
      cursorStyle: "block",
      fontSize: 14,
      fontFamily: "Cascadia Code, Consolas, monospace",
      scrollback: 1000,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(container);
    // 输入法组合跟随光标修复（同桌面端）：锚定稳定格 + 一次组合只定位一次
    applyImeCompositionFix(term);

    // cellWidth 就绪的可靠信号：canvas 首次渲染后 onRender 触发，此时 fit 才能算出正确 cols。
    // 浏览器加载时布局未完成容器宽为 0 → 首帧渲染前 fit 会算错；首帧渲染后补一次正确 fit。
    let renderedOnce = false;
    const renderDisposable = term.onRender(() => {
      if (!renderedOnce) {
        renderedOnce = true;
        safeFit();
      }
    });

    // 鲁棒 fit（与桌面 XTermTerminal 的 safeFit 一致）：
    // 容器不可见（浏览器加载中布局未完成 / 宽为 0）时 FitAddon 会算出 cols=2，
    // 直接发给 PTY 会让 bash/Claude Code 按 2~8 列排版 → 每个词单独换行（"堆在一起"）。
    // 容器变可见后由 ResizeObserver 再次触发正确 fit。
    // ⚠️ cellWidth 未就绪时 fit 还会算出"容器宽但 cols 偏小"的中间错误值（15~40），
    // 只判断 <10 漏不掉但拦不住 → 用动态阈值（cols×字符宽应接近容器宽）判断并重试。
    // 与桌面 XTermTerminal 同构的三重防御：
    //   1. fit 异常时立即把前端 cols 回滚到 lastGoodDims（fit() 已改坏前端，即使不写
    //      PTY，前端也按窄列 wrap 已有输出 → 每词一行）
    //   2. 容器过窄（<200px）跳过 fit 保留当前 cols，避免瞬时窄布局算出小 cols
    //   3. 容器不可见 / cols 不合理两套独立重试计数，避免互相耗尽
    let fitRetry = 0;
    let badColsRetry = 0;
    let lastGoodDims: { cols: number; rows: number } | null = null;
    const safeFit = () => {
      const w = container.offsetWidth;
      const h = container.offsetHeight;
      // cellWidth 未就绪（canvas 首帧未渲染）期间 fit 算出的 cols 不可信：
      // "容器宽但 cols 偏小"的中间错误值（如 250px 容器算出 14 列）能通过 w/18 校验
      // 写入 PTY → 每词一行。干脆不 fit，只少量重试；等 canvas 首帧渲染
      // （onRender → renderedOnce=true）后再真正 fit（此时 cellWidth 可信，一次算对）。
      if (!renderedOnce) {
        if (badColsRetry < 12) {
          badColsRetry++;
          setTimeout(safeFit, 200);
        }
        return;
      }
      if (w <= 0 || h <= 0) {
        if (fitRetry < 10) {
          fitRetry++;
          setTimeout(safeFit, 150);
        }
        return;
      }
      if (w < 200 || h < 80) {
        if (fitRetry < 10) {
          fitRetry++;
          setTimeout(safeFit, 150);
        }
        return;
      }
      try {
        fit.fit();
      } catch {
        /* ignore */
      }
      const dims = fit.proposeDimensions();
      if (dims) {
        // 合理性校验（与桌面 XTermTerminal 一致）：cellWidth 未就绪时 fit 算出"容器宽但
        // cols 偏小"的中间错误值。按每字符 ~12px 估容量下限（真实 ~8.4px 留 30% 余量，
        // cellWidth 就绪时不会误拦），低于它视为异常并重试。
        const minCols = Math.floor(w / 12);
        const minRows = Math.floor(h / 32);
        if (dims.cols < Math.min(minCols, 20) || dims.rows < Math.min(minRows, 8)) {
          if (lastGoodDims) {
            try {
              term.resize(lastGoodDims.cols, lastGoodDims.rows);
            } catch {
              /* ignore */
            }
          }
          if (badColsRetry < 12) {
            badColsRetry++;
            setTimeout(safeFit, 250);
          }
          return;
        }
        lastGoodDims = { cols: dims.cols, rows: dims.rows };
        badColsRetry = 0;
        // 记忆尺寸：下次新建 PTY 直接以此出生，避免创建后 resize 触发重绘
        saveLastTermSize(dims.cols, dims.rows);
      }
      fitRetry = 0;
    };

    // 本地乐观回显（local echo）：手机远程打字立即在本地显示，不等 PTY 回显。
    // 痛点：cli.xyuai.me 走 frp（手机→VPS→本地→VPS→手机，RTT 500ms+），
    // 若等 PTY 回显，每个字符要等一个完整网络往返，打字像"卡顿"。
    // 方案：本地立即显示 + 维护 echoBuf，后端回显时按前缀去重（bash 默认逐字符回显，
    // 正好被消费；Claude Code 等 TUI 自绘会覆盖本地 echo，去重失败但无害）。
    let echoBuf = "";
    // 暂停检测：本地 echo 的字符若 2s 内未被 PTY 回显消费（密码输入 stty -echo、
    // Claude Code/vim 等 TUI 自绘不回显），说明此模式下本地 echo 会出错（密码明文
    // 泄漏 / 字符闪现），自动暂停本地 echo，直到用户按回车提交命令再恢复。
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

    // 输出批量 flush（与桌面 XTermTerminal 一致的做法）
    const queue: string[] = [];
    let raf: number | null = null;
    let disposed = false;
    let unlisten: (() => void) | null = null;

    onPtyOutput(session.id, (base64) => {
      if (disposed) return;
      try {
        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        const text = new TextDecoder("utf-8").decode(bytes);
        // 去重：消费回显中与本地乐观回显重复的前缀（bash 逐字符回显时每个字符都能对上）
        let remaining = text;
        if (echoBuf.length > 0) {
          let i = 0;
          while (i < text.length && echoBuf.length > 0 && text[i] === echoBuf[0]) {
            i++;
            echoBuf = echoBuf.slice(1);
          }
          if (i > 0) remaining = text.slice(i);
          // 还有未确认的回显 → 分两种情况：
          if (echoBuf.length > 0) {
            if (text.includes("\x1b")) {
              // TUI 自绘模式（Claude Code/vim）：回显是"整行重绘 escape 序列"
              // （如 \r\x1b[K❯ 你）而非原样字符，本地 echo 会被重绘覆盖（不双显）。
              // 清空 echoBuf 并取消暂停计时——否则 2s 超时会误判"无回显"暂停 local
              // echo，之后每击一键都等 PTY 回显（打字卡的根本原因之一）。
              echoBuf = "";
              if (echoTimer !== null) {
                clearTimeout(echoTimer);
                echoTimer = null;
              }
            } else {
              // 普通模式（bash 等）：回显未消费完 → 重新计时，等后续回显
              armEchoCheck();
            }
          } else if (echoTimer !== null) {
            clearTimeout(echoTimer);
            echoTimer = null;
          }
        }
        if (remaining) {
          queue.push(remaining);
          if (raf === null) {
            raf = requestAnimationFrame(() => {
              raf = null;
              const combined = queue.join("");
              queue.length = 0;
              term.write(combined);
            });
          }
        }
      } catch {
        /* 忽略坏块 */
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });

    const dataSub = term.onData((data) => {
      terminalWrite(session.id, data).catch(() => {});
      // 乐观回显：仅可打印字符本地立即显示；退格/回车/控制序列不本地 echo。
      // 退格不画屏（bash 会回显退格序列，本地也删会双删乱屏），只清 echoBuf；
      // 回车与控制序列交给后端回显，避免本地画错光标/屏幕。
      if (data.startsWith("\x1b")) {
        echoBuf = "";
        return;
      }
      if (data === "\r") {
        echoBuf = "";
        echoSuspended = false; // 提交新命令 → 回显模式恢复
        return;
      }
      if (data === "\x7f" || data === "\b") {
        // 退格不画屏（bash 会回显退格序列，本地也删会双删乱屏），只从 echoBuf 弹出
        // 最后一个 Unicode 码点（Array.from 按码点切，避免 emoji 等代理对被切半个）
        const arr = Array.from(echoBuf);
        arr.pop();
        echoBuf = arr.join("");
        if (!echoSuspended) armEchoCheck();
        return;
      }
      if (echoSuspended) {
        // 暂停期：只发送不本地显示，避免密码明文 / TUI 字符闪现
        return;
      }
      // 乐观回显：可打印文本（英文单键 / 中文单字 / IME 上屏词组 / 短粘贴）全部本地
      // 立即显示并记入 echoBuf，等 PTY 回显时按前缀消费去重。中文 IME 上屏是一次性整串
      // 到达，若只对单字符 echo，中文词组就得等 PTY 回显 → 0.5s 延迟（"打字卡"的根源）。
      // bash 对输入原样逐字符回显，前缀匹配能消费干净，无双显示。
      // 排除：控制字符（Tab 等，bash 回显补全结果整行重写，残留 \t 会误触发 2s 暂停）；
      // 超长输入（>32 字符，大段粘贴时 PTY 回显与本地显示难以逐字对齐，本地抢先会双显）。
      const hasControl = /[\x00-\x1f\x7f]/.test(data);
      if (!hasControl && data.length <= 32) {
        term.write(data);
        echoBuf += data;
        armEchoCheck();
      } else {
        echoBuf = "";
      }
    });
    const resizeSub = term.onResize(({ cols, rows }) => {
      // cellWidth 未就绪（canvas 首帧未渲染）期间 fit 算出的 cols 不可信：
      // 一律拦截不写 PTY（写进去就是每词一行）。等 onRender 首帧后再放行。
      if (!renderedOnce) return;
      // 过滤极端尺寸：FitAddon 在不可见容器上会算出 cols=2/rows 极小，写入 PTY 破坏排版
      if (cols < 10 || rows < 2) return;
      // cellWidth 未就绪时 fit 可能算出"容器宽但 cols 偏小"的中间错误值（15~40），
      // 只过滤 <10 拦不住 → 写入 PTY 导致每词一行。按容器宽度动态校验（每字符 ~12px，
      // 真实 ~8.4px 留余量），异常则跳过。
      if (container.offsetWidth > 200 && cols < Math.floor(container.offsetWidth / 12)) {
        setTimeout(safeFit, 200);
        return;
      }
      terminalResize(session.id, cols, rows).catch(() => {});
    });

    // ResizeObserver 也走 safeFit：容器不可见（display:none）时跳过，避免把 cols=2 写进 PTY
    const ro = new ResizeObserver(() => {
      safeFit();
    });
    ro.observe(container);

    // 触摸滚动：主方案是 CSS 把 .xterm-viewport 提到 canvas 之上（见 web.css），
    // 手指直接原生滚动该容器（带惯性）。这里只兜底处理全屏 TUI（vim/htop，alt buffer）
    // —— 它们没有 scrollback 可滚，把滑动转成方向键发给程序。
    let touchLastY: number | null = null;
    const handleTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 1) touchLastY = e.touches[0].clientY;
    };
    const handleTouchMove = (e: TouchEvent) => {
      if (touchLastY === null || e.touches.length !== 1) return;
      const y = e.touches[0].clientY;
      const dy = y - touchLastY;
      touchLastY = y;
      if (dy === 0) return;
      if (term.buffer.active.type !== "alternate") return; // 主 buffer：交给原生滚动
      const lines = Math.trunc(-dy / 17);
      if (lines === 0) return;
      e.preventDefault(); // alt buffer 无原生滚动可让位，阻止页面手势
      const seq = lines > 0 ? "\x1b[B".repeat(Math.min(lines, 10)) : "\x1b[A".repeat(Math.min(-lines, 10));
      terminalWrite(session.id, seq).catch(() => {});
    };
    const handleTouchEnd = () => {
      touchLastY = null;
    };
    container.addEventListener("touchstart", handleTouchStart, { passive: true });
    container.addEventListener("touchmove", handleTouchMove, { passive: false });
    container.addEventListener("touchend", handleTouchEnd, { passive: true });

    safeFit();
    // cellWidth/字体就绪前首次 fit 可能算出错误 cols，延迟补 fit 兜底
    setTimeout(safeFit, 250);
    setTimeout(safeFit, 800);

    return () => {
      disposed = true;
      unlisten?.();
      dataSub.dispose();
      resizeSub.dispose();
      renderDisposable.dispose();
      ro.disconnect();
      container.removeEventListener("touchstart", handleTouchStart);
      container.removeEventListener("touchmove", handleTouchMove);
      container.removeEventListener("touchend", handleTouchEnd);
      if (raf !== null) cancelAnimationFrame(raf);
      if (echoTimer !== null) clearTimeout(echoTimer);
      term.dispose();
    };
  }, [session.id]);

  return <div ref={containerRef} className="web-term" />;
}

export function WebApp() {
  const [projects, setProjects] = useState<WebProject[]>([]);
  const [sessions, setSessions] = useState<WebSession[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showProjects, setShowProjects] = useState(true);

  useEffect(() => {
    // 版本标记：F12 Console 一眼确认浏览器加载的 bundle 构建时间（排查"改动没生效"）
    console.log(`[cli-manager-web] bundle built at ${__BUILD_TIME__} — 若与最新构建时间不符说明浏览器在用缓存旧版`);
    fetch("/api/projects")
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((list: WebProject[]) => setProjects(list))
      .catch((e) => setError(String(e)))
      .finally(() => setLoading(false));
  }, []);

  const openTerminal = async (p: WebProject) => {
    setError(null);
    let envVars: Record<string, string> | undefined;
    try {
      const parsed = JSON.parse(p.env_vars ?? "{}");
      if (parsed && typeof parsed === "object" && Object.keys(parsed).length > 0) {
        envVars = parsed;
      }
    } catch {
      /* 忽略非法 env_vars */
    }
    try {
      const sid = await terminalCreate({
        cwd: p.path || undefined,
        envVars: envVars ?? null,
        shell: p.shell && p.shell !== "powershell" ? p.shell : null,
      });
      const session: WebSession = { id: sid, projectName: p.name, cwd: p.path, shell: p.shell };
      setSessions((s) => [...s, session]);
      setActiveId(sid);
      setShowProjects(false);
      // 项目配置了启动命令则自动执行（与桌面端一致）
      if (p.startup_cmd) {
        setTimeout(() => {
          terminalWrite(sid, p.startup_cmd + "\r").catch(() => {});
        }, 500);
      }
    } catch (e) {
      setError(`打开终端失败：${String(e)}`);
    }
  };

  const closeSession = async (id: string) => {
    await terminalClose(id).catch(() => {});
    setSessions((s) => s.filter((x) => x.id !== id));
    setActiveId((a) => (a === id ? (sessions.find((x) => x.id !== id)?.id ?? null) : a));
  };

  const logout = () => {
    document.cookie = "cli_manager_password=; Path=/; Max-Age=0; SameSite=Strict";
    location.href = location.pathname;
  };

  const active = sessions.find((s) => s.id === activeId) ?? sessions[0] ?? null;

  return (
    <div className="web-app">
      <header className="web-header">
        <div className="web-brand">
          CLI<span className="web-brand-accent">-</span>Manager
          <span className="web-badge">WEB</span>
        </div>
        <div className="web-header-right">
          <span className="web-host">{location.host}</span>
          <button type="button" className="web-btn" onClick={logout}>
            退出
          </button>
        </div>
      </header>

      <div className="web-body">
        {/* 项目列表 */}
        <aside className={`web-projects ${showProjects ? "web-projects-open" : ""}`}>
          <div className="web-projects-title">
            <span>项目</span>
            <span className="web-count">{projects.length}</span>
          </div>
          {loading && <div className="web-empty">加载中…</div>}
          {error && <div className="web-error">{error}</div>}
          {!loading &&
            projects.map((p) => (
              <button
                key={p.id}
                type="button"
                className="web-project-row"
                onClick={() => openTerminal(p)}
              >
                <span className="web-project-name">{p.name}</span>
                <span className="web-project-meta">
                  {p.cli_tool && <span className="web-chip">{p.cli_tool}</span>}
                  {p.shell && p.shell !== "powershell" && <span className="web-chip">{p.shell}</span>}
                </span>
              </button>
            ))}
          {!loading && projects.length === 0 && (
            <div className="web-empty">暂无项目，请先在桌面端添加。</div>
          )}
        </aside>

        {/* 终端区 */}
        <main className="web-main">
          {sessions.length === 0 ? (
            <div className="web-empty web-empty-main">
              <div className="web-empty-icon">▋</div>
              <p>选择左侧项目打开终端</p>
              <p className="web-empty-sub">点击任意项目，即可在对应目录启动 CLI 终端</p>
            </div>
          ) : (
            <>
              <div className="web-tabs">
                {sessions.map((s) => (
                  <span
                    key={s.id}
                    className={`web-tab ${active?.id === s.id ? "web-tab-active" : ""}`}
                    onClick={() => {
                      setActiveId(s.id);
                      setShowProjects(false);
                    }}
                  >
                    <span className="web-tab-title">{s.projectName}</span>
                    <span
                      className="web-tab-close"
                      role="button"
                      aria-label="关闭终端"
                      onClick={(e) => {
                        e.stopPropagation();
                        void closeSession(s.id);
                      }}
                    >
                      ×
                    </span>
                  </span>
                ))}
                <span
                  className="web-tab-add"
                  role="button"
                  aria-label="打开项目列表"
                  onClick={() => setShowProjects((v) => !v)}
                >
                  ＋
                </span>
              </div>
              {active ? (
                <div className="web-term-wrap">
                  <WebTerminal session={active} />
                </div>
              ) : (
                <div className="web-empty web-empty-main">选择左侧项目打开终端</div>
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
