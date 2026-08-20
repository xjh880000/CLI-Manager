/**
 * Web 模式前端（Phase 1 终端闭环）。
 * 浏览器/手机访问 http://127.0.0.1:17999（或局域网地址）时挂载本组件，
 * 提供：项目列表 → 一键开终端（xterm.js + WebSocket）、多终端标签、退出登录。
 * 桌面模式不渲染本组件（main.tsx 按 isTauri() 分流）。
 */
import { useEffect, useRef, useState } from "react";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { terminalCreate, terminalWrite, terminalResize, terminalClose, onPtyOutput } from "../lib/api";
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
      cursorBlink: true,
      cursorStyle: "block",
      fontSize: 14,
      fontFamily: "Cascadia Code, Consolas, monospace",
      scrollback: 1000,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(container);
    try {
      fit.fit();
    } catch {
      /* ignore */
    }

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
        queue.push(text);
        if (raf === null) {
          raf = requestAnimationFrame(() => {
            raf = null;
            const combined = queue.join("");
            queue.length = 0;
            term.write(combined);
          });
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
    });
    const resizeSub = term.onResize(({ cols, rows }) => {
      terminalResize(session.id, cols, rows).catch(() => {});
    });

    const ro = new ResizeObserver(() => {
      try {
        fit.fit();
      } catch {
        /* ignore */
      }
    });
    ro.observe(container);

    return () => {
      disposed = true;
      unlisten?.();
      dataSub.dispose();
      resizeSub.dispose();
      ro.disconnect();
      if (raf !== null) cancelAnimationFrame(raf);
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
