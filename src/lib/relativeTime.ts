/**
 * 紧凑相对时间格式化（参考 dsh 侧边栏工作区 relativeTime 实现）。
 * 把时间戳转成 "刚刚 / 5分钟 / 3小时 / 2天 / 4个月 / 1年" 这种紧凑格式，
 * 用于侧边栏近期对话行的尾部时间标签。
 */

export type RelativeTimeUnit = "now" | "minutes" | "hours" | "days" | "months" | "years";

export interface RelativeTime {
  unit: RelativeTimeUnit;
  n: number;
}

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

/** 结构化相对时间：桶 + 数量（now 为 0）。 */
export function relativeTime(updatedAt: number, now: number): RelativeTime {
  const diff = Math.max(0, now - updatedAt);
  if (diff < MIN) return { unit: "now", n: 0 };
  if (diff < HOUR) return { unit: "minutes", n: Math.floor(diff / MIN) };
  if (diff < DAY) return { unit: "hours", n: Math.floor(diff / HOUR) };
  if (diff < 30 * DAY) return { unit: "days", n: Math.floor(diff / DAY) };
  if (diff < 365 * DAY) return { unit: "months", n: Math.floor(diff / (30 * DAY)) };
  return { unit: "years", n: Math.floor(diff / (365 * DAY)) };
}

/** 中文紧凑标签，如 "刚刚"、"5分钟"、"3小时"、"2天"、"4个月"、"1年"。 */
export function relativeTimeLabel(updatedAt: number, now: number): string {
  const { unit, n } = relativeTime(updatedAt, now);
  switch (unit) {
    case "now":
      return "刚刚";
    case "minutes":
      return `${n}分钟`;
    case "hours":
      return `${n}小时`;
    case "days":
      return `${n}天`;
    case "months":
      return `${n}个月`;
    case "years":
      return `${n}年`;
  }
}

/** 绝对时间（用于 hover 卡片），如 "2026/08/18 01:18"。 */
export function absoluteTimeLabel(timestamp: number): string {
  const d = new Date(timestamp);
  const pad = (v: number): string => String(v).padStart(2, "0");
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
