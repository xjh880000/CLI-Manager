import { useRef, useCallback, useEffect, useState } from "react";
import { XTermTerminal } from "./XTermTerminal";
import { LiveConversation, extractConversationRef, isNarrowScreen } from "./LiveConversation";
import { isTauri } from "../lib/api";
import { useTerminalStore, type SplitState } from "../stores/terminalStore";
import type { LightThemePalette, DarkThemePalette } from "../stores/settingsStore";

interface Props {
  sessionId: string;
  split: SplitState | undefined;
  isActive?: boolean;
  fontSize: number;
  fontFamily: string;
  resolvedTheme: "dark" | "light";
  terminalThemeName: string;
  lightThemePalette: LightThemePalette;
  darkThemePalette: DarkThemePalette;
}

export function SplitTerminalView({
  sessionId,
  split,
  isActive,
  fontSize,
  fontFamily,
  resolvedTheme,
  terminalThemeName,
  lightThemePalette,
  darkThemePalette,
}: Props) {
  const setSplitRatio = useTerminalStore((s) => s.setSplitRatio);
  const containerRef = useRef<HTMLDivElement>(null);

  // 「对话 / 终端」两种视图：
  // - 终端：xterm 直连 PTY，能看到完整的 TUI 与 ANSI 界面；
  // - 对话：读 Claude Code / Codex 的记录文件（.jsonl）按本机屏幕重排，
  //   手机上也不会被 120 列的桌面宽度挤成一条缝（输入照样写进同一个 PTY）。
  // 默认策略：只有「这个终端是另一端创建的」+「窄屏」+「能认出是哪条会话」时才默认对话视图。
  const session = useTerminalStore((s) => s.sessions.find((x) => x.id === sessionId));
  const conversation = extractConversationRef(session?.startupCmd);
  const follower =
    !!session?.owner && session.owner !== (isTauri() ? "desktop" : "web");
  const [mode, setMode] = useState<"chat" | "term">("term");
  const [userPickedMode, setUserPickedMode] = useState(false);

  useEffect(() => {
    if (userPickedMode) return;
    if (follower && conversation && isNarrowScreen()) setMode("chat");
  }, [follower, conversation?.id, userPickedMode]);

  const toggleMode = useCallback(() => {
    setUserPickedMode(true);
    setMode((m) => (m === "chat" ? "term" : "chat"));
  }, []);

  const handleDragStart = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      const container = containerRef.current;
      if (!container || !split) return;

      const rect = container.getBoundingClientRect();
      const isH = split.direction === "horizontal";

      const onMove = (ev: MouseEvent) => {
        const ratio = isH
          ? (ev.clientX - rect.left) / rect.width
          : (ev.clientY - rect.top) / rect.height;
        setSplitRatio(sessionId, ratio);
      };

      const onUp = () => {
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
      };

      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
      document.body.style.cursor = isH ? "col-resize" : "row-resize";
      document.body.style.userSelect = "none";
    },
    [sessionId, split, setSplitRatio],
  );

  // Render stacked terminals (multiple terminals stacked below each other)
  if (split?.stackIds && split.stackRatios) {
    const stackIds = [sessionId, ...split.stackIds.filter(s => s !== sessionId)];
    const ratios = [1 - (stackIds.length - 1) * 0.1, ...Array(Math.max(0, stackIds.length - 1)).fill(0.1)];

    return (
      <div ref={containerRef} className="w-full h-full flex flex-col min-h-0">
        {stackIds.map((sid, idx) => (
          <div
            key={sid}
            className="overflow-hidden border-t border-border/30 first:border-t-0"
            style={{ flex: idx === stackIds.length - 1 ? 1 : `0 0 ${ratios[idx] * 100}%` }}
          >
            <XTermTerminal
              sessionId={sid}
              isActive={isActive && sid === sessionId}
              fontSize={fontSize}
              fontFamily={fontFamily}
              resolvedTheme={resolvedTheme}
              terminalThemeName={terminalThemeName}
              lightThemePalette={lightThemePalette}
              darkThemePalette={darkThemePalette}
            />
          </div>
        ))}
      </div>
    );
  }

  if (!split) {
    if (conversation && mode === "chat") {
      return (
        <div className="relative w-full h-full min-h-0">
          <LiveConversation sessionId={sessionId} conversation={conversation} />
          <button type="button" className="ui-view-toggle" onClick={toggleMode}>
            终端
          </button>
        </div>
      );
    }
    return (
      <div className="relative w-full h-full min-h-0">
        <XTermTerminal
          sessionId={sessionId}
          isActive={isActive}
          fontSize={fontSize}
          fontFamily={fontFamily}
          resolvedTheme={resolvedTheme}
          terminalThemeName={terminalThemeName}
          lightThemePalette={lightThemePalette}
          darkThemePalette={darkThemePalette}
        />
        {conversation && (
          <button type="button" className="ui-view-toggle" onClick={toggleMode}>
            对话
          </button>
        )}
      </div>
    );
  }

  const isH = split.direction === "horizontal";
  const first = `${split.ratio * 100}%`;
  const second = `${(1 - split.ratio) * 100}%`;

  return (
    <div ref={containerRef} className="w-full h-full flex" style={{ flexDirection: isH ? "row" : "column" }}>
      <div className="overflow-hidden" style={{ [isH ? "width" : "height"]: first }}>
        <XTermTerminal
          sessionId={sessionId}
          isActive={isActive}
          fontSize={fontSize}
          fontFamily={fontFamily}
          resolvedTheme={resolvedTheme}
          terminalThemeName={terminalThemeName}
          lightThemePalette={lightThemePalette}
          darkThemePalette={darkThemePalette}
        />
      </div>
      <div
        onMouseDown={handleDragStart}
        className="shrink-0 hover:opacity-100 transition-colors"
        style={{
          [isH ? "width" : "height"]: "4px",
          backgroundColor: "var(--border)",
          cursor: isH ? "col-resize" : "row-resize",
        }}
      />
      <div className="overflow-hidden" style={{ [isH ? "width" : "height"]: second }}>
        <XTermTerminal
          sessionId={split.secondSessionId}
          isActive={isActive}
          fontSize={fontSize}
          fontFamily={fontFamily}
          resolvedTheme={resolvedTheme}
          terminalThemeName={terminalThemeName}
          lightThemePalette={lightThemePalette}
          darkThemePalette={darkThemePalette}
        />
      </div>
    </div>
  );
}
