import type { Task } from '../lib/types';

export type StreamState = 'downloading' | 'waiting' | 'paused' | 'error' | 'complete';

// 进度条是状态指示：每种填充色对轨道至少 3:1（WCAG 1.4.11），所以不用半透明的填充。
const fills: Record<StreamState, string> = {
  downloading: 'bg-stream-strong',
  waiting: 'bg-stream-muted',
  paused: 'bg-stream-muted',
  error: 'bg-bad',
  complete: 'bg-good',
};

/** 任务状态到进度条样式的映射：任务列表和详情共用，两处显示一致。 */
export function streamState(task: Task): StreamState {
  switch (task.status) {
    case 'active':
      return 'downloading';
    case 'waiting':
      return 'waiting';
    case 'paused':
      return 'paused';
    case 'error':
      return 'error';
    case 'complete':
      return 'complete';
    default:
      return 'paused';
  }
}

interface StreamBarProps {
  /** 0 到 1。 */
  value: number;
  state: StreamState;
  label: string;
}

/**
 * 水流进度条：下载中流动，暂停静止，失败变红，完成时一次性填满。
 * 流动动效在“减少动态效果”下关闭（见 styles.css）。
 */
export default function StreamBar({ value, state, label }: StreamBarProps) {
  const clamped = Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));
  const width = `${Math.round(clamped * 1000) / 10}%`;

  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(clamped * 100)}
      className="h-1.5 w-full overflow-hidden rounded-full bg-line"
    >
      <div
        className={`stream-fill h-full rounded-full transition-[width] duration-300 ${fills[state]}`}
        style={{ width }}
      >
        {state === 'downloading' && <div className="stream-flow h-full w-full" />}
      </div>
    </div>
  );
}
