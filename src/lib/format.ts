import type { Lang } from './types';

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];

/** 字节数 → 带单位的字符串。十进制进位（1000），一直格式化到 PB。 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';

  let unit = 0;
  let value = bytes;
  while (unit < UNITS.length - 1 && value >= 1000) {
    value /= 1000;
    unit += 1;
  }

  if (unit === 0) {
    const rounded = Math.round(value);
    return rounded < 1000 ? `${rounded} B` : `1.0 ${UNITS[1]}`;
  }

  let rounded = Math.round(value * 10) / 10;
  if (rounded >= 1000 && unit < UNITS.length - 1) {
    rounded = 1;
    unit += 1;
  }
  return `${rounded.toFixed(1)} ${UNITS[unit]}`;
}

/** 字节/秒 → 带单位的字符串，0 也带单位。 */
export function formatSpeed(bytesPerSecond: number): string {
  return `${formatBytes(bytesPerSecond)}/s`;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** 剩余秒数 → “45 秒”“4 分 05 秒”“1 小时 02 分”。未知或 0 返回 —。 */
export function formatDuration(seconds: number, lang: Lang = 'zh'): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '—';

  const total = Math.round(seconds);
  if (total <= 0) return '—';

  if (total < 60) return lang === 'zh' ? `${total} 秒` : `${total} s`;

  if (total < 3600) {
    const minutes = Math.floor(total / 60);
    const rest = total % 60;
    return lang === 'zh'
      ? `${minutes} 分 ${pad2(rest)} 秒`
      : `${minutes} min ${pad2(rest)} s`;
  }

  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  return lang === 'zh'
    ? `${hours} 小时 ${pad2(minutes)} 分`
    : `${hours} h ${pad2(minutes)} min`;
}

/** 已完成 / 总大小 → 0 到 1 的比例。总大小未知时为 0。 */
export function percent(completed: number, total: number): number {
  if (!Number.isFinite(completed) || completed <= 0) return 0;
  if (!Number.isFinite(total) || total <= 0) return 0;
  return Math.min(1, completed / total);
}
