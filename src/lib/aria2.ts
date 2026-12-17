import type { TaskRecord, TaskRecords } from './records';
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

/** 路径的最后一段，兼容 / 和 \。 */
export function basename(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] ?? '';
}

/**
 * 任务名：bittorrent.info.name → 档案里的文件名 → Magnet <前 8 位>… → gid。
 * 磁力链接在拿到元数据前没有 bittorrent，这时用档案里的名字或 infoHash。
 */
export function taskName(task: Aria2Task, cached?: string | null): string {
  const torrentName = task.bittorrent?.info?.name;
  if (torrentName) return torrentName;
  if (cached) return cached;
  if (task.infoHash) return `Magnet ${task.infoHash.slice(0, 8)}…`;
  return task.gid;
}

/** aria2 的原始对象 → 界面模型。缺失字段一律取默认值；时间取自档案。 */
export function toTask(task: Aria2Task, record?: TaskRecord | null): Task {
  const uploadSpeed = num(task.uploadSpeed);
  const isTorrent = Boolean(task.bittorrent) || Boolean(task.infoHash);

  return {
    gid: task.gid,
    status: task.status,
    name: taskName(task, record?.name),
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
    addedOn: record?.addedAt ?? null,
    completedOn: record?.finishedAt ?? null,
    isTorrent,
    hasMetadata: Boolean(task.bittorrent),
    infoHash: task.infoHash ?? null,
  };
}

function byFinished(a: Task, b: Task): number {
  const left = a.completedOn ?? a.addedOn ?? 0;
  const right = b.completedOn ?? b.addedOn ?? 0;
  return right - left;
}

function push(views: TaskViews, task: Task): void {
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

/**
 * 把快照里的任务分到四个视图：
 * active → 正在下载；waiting / paused → 等待中；complete → 已完成；error → 失败。
 * removed（已从队列移除、只剩记录）不进任何视图。
 *
 * 已结束但 aria2 里已经没有的任务（重启之后）从档案恢复。已结束的两个视图按结束时间从新到旧排。
 */
export function partition(
  snapshot: Pick<StateSnapshot, 'active' | 'waiting' | 'stopped'>,
  records: TaskRecords = {},
): TaskViews {
  const views: TaskViews = { downloading: [], waiting: [], completed: [], failed: [] };
  const live = new Set<string>();
  // 三次查询之间任务可能换了队列，同一个 gid 会出现在两个列表里；后查到的状态更新
  const tasks = new Map<string, Task>();

  const collect = (list: Aria2Task[] | undefined): void => {
    for (const raw of list ?? []) {
      live.add(raw.gid);
      tasks.set(raw.gid, toTask(raw, records[raw.gid]));
    }
  };

  collect(snapshot.active);
  collect(snapshot.waiting);
  collect(snapshot.stopped);
  for (const task of tasks.values()) push(views, task);

  for (const [gid, record] of Object.entries(records)) {
    if (live.has(gid) || record.task === null) continue;
    push(views, toTask(record.task, record));
  }

  views.completed.sort(byFinished);
  views.failed.sort(byFinished);

  return views;
}

export type SortKey = 'default' | 'name' | 'size';

/** 默认顺序不动；按名称（自然顺序）或大小（从大到小）排。 */
export function sortTasks(list: Task[], sort: SortKey, locale: string): Task[] {
  if (sort === 'default') return list;
  const byName = (a: Task, b: Task): number =>
    a.name.localeCompare(b.name, locale, { numeric: true, sensitivity: 'base' });
  const sorted = [...list];
  if (sort === 'name') sorted.sort(byName);
  else sorted.sort((a, b) => b.total - a.total || byName(a, b));
  return sorted;
}

/** 任务在磁盘上的路径：下载目录 + 任务名。 */
export function taskPath(task: Task): string {
  const dir = task.dir.replace(/[\\/]+$/, '');
  if (!dir) return task.name;
  const separator = dir.includes('\\') && !dir.includes('/') ? '\\' : '/';
  return `${dir}${separator}${task.name}`;
}

/**
 * “另存为”能不能用这个名字。只接受纯文件名：带路径分隔符的名字会让 aria2
 * 写到下载目录外面，Windows 上其余几个字符和末尾的点、空格也建不出文件。
 */
export function isFileName(name: string): boolean {
  if (name === '' || name === '.' || name === '..') return false;
  // eslint-disable-next-line no-control-regex
  return !/[\\/:*?"<>|\u0000-\u001f]/.test(name) && !/[. ]$/.test(name);
}
