/**
 * 输入法组合文字/候选窗「跟随光标」修复（xterm.js 6.0.0）。
 *
 * 现象：AI 生成内容时用中文打字，输入法的组合文字和候选窗会在终端里满屏乱跳
 * （AI 不生成时打字正常；cmd / Windows Terminal 里没问题，只有 CLI-Manager 会）。
 *
 * 根因：xterm.js 的 CompositionHelper.updateCompositionElements() 会把
 * 「组合浮层 .composition-view」和「隐藏输入框 .xterm-helper-textarea
 * （Windows 输入法候选窗的定位锚点）」定位到「当前光标所在格」；
 * 而该函数挂在 onRender 上 —— 组合期间每一帧重绘都会重新定位一次。
 * claude 等 TUI 流式生成时会不停重绘、光标满屏跑（实测 8 秒 2833 次定位，
 * 旋转动画/计数刷新把光标在 35~40 行之间反复拉），组合文字与候选窗就被拽着一起跳。
 * 系统控制台（cmd/conhost）走原生输入法，没有这段跟随逻辑，所以不跳。
 *
 * 修法（两道保险）：
 * 1. 锚点 = 「最后稳定停留 ≥800ms 的光标格」——生成中光标一直在动，稳定不了，
 *    锚点就保持为生成开始前的位置（claude 的输入框）；空闲打字时光标本来就稳，
 *    锚点=当前光标，行为与原生一致。
 * 2. 一次组合（compositionstart→end）只定位一次并锁存——打字过程中绝对不动，
 *    彻底杜绝"输入过程中候选窗乱跳"。
 *
 * 仅在 xterm 内部结构符合预期时生效；任何异常静默放弃，不影响终端基本功能。
 * （升级 xterm 后如果内部结构变了，本补丁自动失效而不是搞坏终端；届时重新适配。）
 */
import type { Terminal } from "@xterm/xterm";

/** 光标在一个格子上停留超过该时长才算「稳定」。
 *  实测：生成中文字流式输出时光标定位间隔多为 0ms；工具执行（转圈脉冲）时
 *  最长有 ~560ms 静止 → 取 800ms 保证生成任何阶段锚点都不会被带偏。 */
const SETTLE_MS = 800;

/** 「生成中」判据：最近 1 秒光标移动次数超过该值。
 *  实测：AI 流式生成时光标每秒移动 ~350 次（8 秒 2833 次）；空闲打字最多
 *  每秒 10 次（每次上屏才移动）→ 取 30 留 3 倍以上余量。
 *  为什么要这个判据：空闲连续打字时，每次上屏（光标 +2 格）都会重置
 *  SETTLE_MS 计时器 → 稳定格永不更新 → 组合文字会锚定到「开始打字前」的
 *  旧位置且越打越偏。所以只在「确实生成中」才用稳定格，空闲时用当前光标
 *  （与原生行为完全一致，零退化）。 */
const MOVE_RATE_THRESHOLD = 30;

interface CompositionHelperLike {
  _isComposing: boolean;
  _textarea: HTMLTextAreaElement;
  _compositionView: HTMLDivElement;
  _bufferService: {
    buffer: { x: number; y: number; isCursorInViewport: boolean };
    cols: number;
  };
  _optionsService: { rawOptions: { fontFamily: string; fontSize: number } };
  _renderService: { dimensions: { css: { cell: { width: number; height: number } } } };
  updateCompositionElements: (immediate?: boolean) => void;
  compositionstart: () => void;
}

interface TerminalCoreLike {
  _compositionHelper?: CompositionHelperLike;
  onCursorMove?: (cb: () => void) => unknown;
}

export function applyImeCompositionFix(term: Terminal): void {
  try {
    const core = (term as unknown as { _core?: TerminalCoreLike })._core;
    const helper = core?._compositionHelper;
    if (
      !core?.onCursorMove ||
      !helper ||
      !helper._bufferService ||
      !helper._renderService ||
      !helper._optionsService ||
      !helper._compositionView ||
      !helper._textarea ||
      typeof helper.compositionstart !== "function" ||
      typeof helper.updateCompositionElements !== "function"
    ) {
      return; // xterm 内部结构不符合预期 → 放弃补丁
    }

    // ---- 保险 1：追踪「最后稳定停留的光标格」 ----
    let lastX = -1;
    let lastY = -1;
    let stableX = -1;
    let stableY = -1;
    let settleTimer: ReturnType<typeof setTimeout> | undefined;

    // 追踪最近 1 秒的光标移动时间戳（用于区分「生成中」与「空闲打字」）
    const moveTimes: number[] = [];
    const pruneMoveTimes = (now: number) => {
      while (moveTimes.length && now - moveTimes[0] > 1000) moveTimes.shift();
    };

    core.onCursorMove(() => {
      const b = helper._bufferService.buffer;
      if (!b || (b.x === lastX && b.y === lastY)) return;
      lastX = b.x;
      lastY = b.y;
      const now = performance.now();
      moveTimes.push(now);
      pruneMoveTimes(now);
      if (settleTimer !== undefined) clearTimeout(settleTimer);
      settleTimer = setTimeout(() => {
        settleTimer = undefined;
        stableX = lastX;
        stableY = lastY;
      }, SETTLE_MS);
    });

    // ---- 定位组合浮层 + textarea（复刻 xterm 原逻辑，只是坐标换成锚点格） ----
    const positionAt = (cellX: number, cellY: number) => {
      const cell = helper._renderService.dimensions.css.cell;
      const cols = helper._bufferService.cols;
      const x = Math.min(cellX, cols - 1);
      const left = x * cell.width;
      const top = cellY * cell.height;
      const cv = helper._compositionView;
      const ta = helper._textarea;
      cv.style.left = left + "px";
      cv.style.top = top + "px";
      cv.style.height = cell.height + "px";
      cv.style.lineHeight = cell.height + "px";
      cv.style.fontFamily = helper._optionsService.rawOptions.fontFamily;
      cv.style.fontSize = helper._optionsService.rawOptions.fontSize + "px";
      const r = cv.getBoundingClientRect();
      ta.style.left = left + "px";
      ta.style.top = top + "px";
      ta.style.width = Math.max(r.width, 1) + "px";
      ta.style.height = Math.max(r.height, 1) + "px";
      ta.style.lineHeight = r.height + "px";
    };

    // ---- 保险 2：接管组合期定位 —— 锚定稳定格 + 一次组合只定位一次（锁存） ----
    let latchedX = -1;
    let latchedY = -1;

    const origUpdate = helper.updateCompositionElements.bind(helper);
    helper.updateCompositionElements = (immediate?: boolean) => {
      if (!helper._isComposing) {
        latchedX = -1; // 组合结束 → 解除锁存
        return; // 非组合期原本就是空操作
      }
      if (latchedX < 0) {
        const b0 = helper._bufferService.buffer;
        // 判据：最近 1 秒光标移动是否高频（= AI 生成中，光标满屏乱跳）。
        // 生成中 → 锚定「稳定格」（生成前的位置，不乱跳）；
        // 空闲（打字/静止）→ 锚定当前光标（与原生行为一致，连续打字不滞后）。
        const now = performance.now();
        pruneMoveTimes(now);
        const generating = moveTimes.length > MOVE_RATE_THRESHOLD;
        const useStable = generating && stableX >= 0;
        latchedX = useStable ? stableX : b0 ? b0.x : 0;
        latchedY = useStable ? stableY : b0 ? b0.y : 0;
      }
      try {
        const b = helper._bufferService.buffer;
        if (b && b.isCursorInViewport) positionAt(latchedX, latchedY);
      } catch {
        return origUpdate(immediate); // 意外情况退回原逻辑，别把终端搞坏
      }
      if (!immediate) setTimeout(() => helper.updateCompositionElements(true), 0);
    };

    // 新一次组合开始 → 解除锁存，用最新锚点重新定位
    const origStart = helper.compositionstart.bind(helper);
    helper.compositionstart = () => {
      latchedX = -1;
      latchedY = -1;
      origStart();
    };
  } catch {
    // 补丁失败不影响终端基本功能
  }
}
