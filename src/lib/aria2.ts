import type { Aria2Task, StateSnapshot, Task, TaskViews } from './types';

function num(value: string | undefined): number {
  if (value === undefined || value === '') return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function optionalNum(value: string | undefined): number | null {
  if (value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** aria2 的时间戳是 Unix 秒；0 或缺失表示未知。 */
function time(value: string | undefined): number | null {
  const parsed = optionalNum(value);
  return parsed === null || parsed <= 0 ? null : parsed;
}

/** 路径的最后一段，兼容 / 和 \。 */
export function basename(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] ?? '';
}

/**
 * 任务名：bittorrent.info.name → 缓存的文件名 → Magnet <前 8 位>… → gid。
 * 磁力链接在拿到元数据前没有 bittorrent，这时用缓存或 infoHash。
 */
export function taskName(task: Aria2Task, cached?: string | null): string {
  const torrentName = task.bittorrent?.info?.name;
  if (torrentName) return torrentName;
  if (cached) return cached;
  if (task.infoHash) return `Magnet ${task.infoHash.slice(0, 8)}…`;
  return task.gid;
}

/** aria2 的原始对象 → 界面模型。缺失字段一律取默认值。 */
export function toTask(task: Aria2Task, cached?: string | null): Task {
  const uploadSpeed = num(task.uploadSpeed);
  const isTorrent = Boolean(task.bittorrent) || Boolean(task.infoHash);

  return {
    gid: task.gid,
    status: task.status,
    name: taskName(task, cached),
    total: num(task.totalLength),
    completed: num(task.completedLength),
    uploaded: num(task.uploadLength),
    downloadSpeed: num(task.downloadSpeed),
    uploadSpeed,
    connections: num(task.connections),
    seeders: optionalNum(task.numSeeders),
    seeding:
      task.seeder === 'true' ||
      (isTorrent && task.status === 'complete' && uploadSpeed > 0),
    dir: task.dir ?? '',
    errorMessage: task.errorMessage ? task.errorMessage : null,
    addedOn: time(task.addedOn),
    completedOn: time(task.completedOn),
    isTorrent,
    infoHash: task.infoHash ?? null,
  };
}

function byFinished(a: Task, b: Task): number {
  const left = a.completedOn ?? a.addedOn ?? 0;
  const right = b.completedOn ?? b.addedOn ?? 0;
  return right - left;
}

/**
 * 把快照里的任务分到四个视图：
 * active → 正在下载；waiting / paused → 等待中；complete → 已完成；error → 失败。
 * removed（已从队列移除、只剩记录）不进任何视图。
 */
export function partition(
  snapshot: Pick<StateSnapshot, 'active' | 'waiting' | 'stopped'>,
  names: Record<string, string> = {},
): TaskViews {
  const views: TaskViews = { downloading: [], waiting: [], completed: [], failed: [] };

  const collect = (list: Aria2Task[] | undefined): void => {
    for (const raw of list ?? []) {
      const task = toTask(raw, names[raw.gid]);
      switch (task.status) {
        case 'active':
          views.downloading.push(task);
          break;
        case 'waiting':
        case 'paused':
          views.waiting.push(task);
          break;
        case 'complete':
          views.completed.push(task);
          break;
        case 'error':
          views.failed.push(task);
          break;
        default:
          break;
      }
    }
  };

  collect(snapshot.active);
  collect(snapshot.waiting);
  collect(snapshot.stopped);

  views.completed.sort(byFinished);
  views.failed.sort(byFinished);

  return views;
}

/** 任务在磁盘上的路径：下载目录 + 任务名。 */
export function taskPath(task: Task): string {
  const dir = task.dir.replace(/[\\/]+$/, '');
  if (!dir) return task.name;
  const separator = dir.includes('\\') && !dir.includes('/') ? '\\' : '/';
  return `${dir}${separator}${task.name}`;
}
