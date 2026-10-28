/**
 * 手机端终端快捷键条（≤768px 才渲染）。
 *
 * 软键盘上没有 Esc / Tab / 方向键 / Ctrl，Claude Code 这类 TUI 的菜单选择、
 * 中断、补全在手机上几乎没法操作。这里给一排常用键，直接写入 PTY——
 * 与键盘输入走同一条路径，终端会像真的按了这些键一样响应。
 */
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { terminalWrite } from "../lib/api";

const KEYS: Array<{ label: string; seq: string; title: string }> = [
  { label: "Esc", seq: "\x1b", title: "Esc" },
  { label: "Tab", seq: "\t", title: "Tab（补全）" },
  { label: "↑", seq: "\x1b[A", title: "上" },
  { label: "↓", seq: "\x1b[B", title: "下" },
  { label: "←", seq: "\x1b[D", title: "左" },
  { label: "→", seq: "\x1b[C", title: "右" },
  { label: "⏎", seq: "\r", title: "回车" },
  { label: "Ctrl+C", seq: "\x03", title: "中断当前命令" },
  { label: "Ctrl+D", seq: "\x04", title: "退出当前会话" },
];

/** 窄屏判定：与 mobile.css 的 768px 断点保持一致，桌面端不渲染。 */
function useIsNarrowScreen(): boolean {
  const [narrow, setNarrow] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(max-width: 768px)").matches
  );
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 768px)");
    const onChange = () => setNarrow(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return narrow;
}

export function MobileTerminalKeys({ sessionId }: { sessionId: string | null }) {
  const narrow = useIsNarrowScreen();
  if (!narrow || !sessionId) return null;

  // 手机上从别处复制命令再贴进终端：xterm 的长按粘贴在部分浏览器里会被
  // 终端自己的选择逻辑抢掉，给一个显式按钮最稳（读不到就提示用键盘粘贴）。
  const handlePaste = async () => {
    try {
      if (!navigator.clipboard?.readText) throw new Error("clipboard unavailable");
      const text = await navigator.clipboard.readText();
      if (!text) {
        toast.info("剪贴板是空的");
        return;
      }
      // 终端要的是回车符，不是换行符；多行命令逐行执行
      await terminalWrite(sessionId, text.replace(/\r?\n/g, "\r"));
    } catch {
      toast.error("无法读取剪贴板", {
        description: "浏览器未授权剪贴板，请用系统键盘的「粘贴」",
      });
    }
  };

  return (
    <div className="ui-mobile-keys" role="toolbar" aria-label="终端快捷键">
      {KEYS.map((key) => (
        <button
          key={key.label}
          type="button"
          className="ui-mobile-key"
          title={key.title}
          aria-label={key.title}
          onPointerDown={(e) => {
            // 关键：阻止默认行为，保住 xterm 隐藏输入框的焦点 —— 否则点一下键，
            // 软键盘就被收起，等于每按一个键都要重新点终端。
            e.preventDefault();
            terminalWrite(sessionId, key.seq).catch(() => {});
          }}
        >
          {key.label}
        </button>
      ))}
      <button
        type="button"
        className="ui-mobile-key"
        title="从剪贴板粘贴"
        aria-label="从剪贴板粘贴"
        onPointerDown={(e) => {
          e.preventDefault();
          void handlePaste();
        }}
      >
        粘贴
      </button>
    </div>
  );
}
