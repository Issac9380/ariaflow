import type { Aria2Task } from './types';

/**
 * AriaFlow 自己记的任务档案。
 *
 * aria2 1.37 不报告添加和完成时间，会话文件也只保存没下完和出错的任务，
 * 所以“什么时候加的、什么时候结束的、原来的链接是什么”存在这里。
 */
export interface TaskRecord {
  /** 第一次看到的时刻，Unix 秒。 */
  addedAt: number;
  /** 第一次看到已结束（完成或失败）的时刻，Unix 秒；还没结束为 null。 */
  finishedAt: number | null;
  /** 文件名。aria2 没给名字时用链接里的文件名。 */
  name: string | null;
  /** 原始链接，重试时用。 */
  uris: string[];
  /** 新建时填的“另存为”文件名；没填为 null。 */
  out: string | null;
  /** 结束那一刻 aria2 的原始状态；还没结束为 null。 */
  task: Aria2Task | null;
}

export type TaskRecords = Record<string, TaskRecord>;

/** 最多保留这么多条已结束的档案，更早的会被丢掉。 */
export const RECORD_LIMIT = 500;

const STORAGE_KEY = 'ariaflow.records.v1';

/** 结束后的任务不再有速度：存档前清零，档案才不会每秒都变。 */
function frozen(task: Aria2Task): Aria2Task {
  return { ...task, downloadSpeed: '0', uploadSpeed: '0', connections: '0', seeder: 'false' };
}

function sameList(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

/**
 * 按当前的任务列表更新档案。没有变化时返回原对象，调用方据此决定要不要重新渲染。
 *
 * `now` 是当前时刻（Unix 秒），只用于新出现的任务和刚结束的任务。
 *
 * `gone` 是调用方确认已经不在 aria2 里的 gid；不给时，一次不在就算不在。
 * 快照是分三次查询拼起来的，任务在两次查询之间换队列时会漏掉一次，
 * 所以调用方要连续几次不在才确认。
 */
export function updateRecords(
  records: TaskRecords,
  live: Aria2Task[],
  now: number,
  gone?: string[],
): TaskRecords {
  let next: TaskRecords | null = null;
  const present = new Set<string>();

  for (const raw of live) {
    present.add(raw.gid);
    const finished = raw.status === 'complete' || raw.status === 'error';
    const current = (next ?? records)[raw.gid];

    if (!current) {
      next ??= { ...records };
      next[raw.gid] = {
        addedAt: now,
        finishedAt: finished ? now : null,
        name: null,
        uris: [],
        out: null,
        task: finished ? frozen(raw) : null,
      };
      continue;
    }
    if (finished) {
      const task = frozen(raw);
      if (current.task === null) {
        next ??= { ...records };
        next[raw.gid] = { ...current, finishedAt: now, task };
      } else if (JSON.stringify(current.task) !== JSON.stringify(task)) {
        // 已经在档案里：状态以最新的为准（失败原因可能变了），结束时刻不动
        next ??= { ...records };
        next[raw.gid] = { ...current, task };
      }
    } else if (current.task !== null) {
      // 又活了：aria2 重启后会把出错的任务重新加回来重试
      next ??= { ...records };
      next[raw.gid] = { ...current, finishedAt: null, task: null };
    }
  }

  // 不在了、又没归档的档案删掉（被移除的任务）
  const absent = gone ?? Object.keys(records).filter((gid) => !present.has(gid));
  for (const gid of absent) {
    const record = (next ?? records)[gid];
    if (record && record.task === null && !present.has(gid)) {
      next ??= { ...records };
      delete next[gid];
    }
  }

  // 归档上限：结束时间最早的先丢
  const archived = Object.entries(next ?? records).filter(([, record]) => record.task !== null);
  if (archived.length > RECORD_LIMIT) {
    next ??= { ...records };
    archived.sort((left, right) => (right[1].finishedAt ?? 0) - (left[1].finishedAt ?? 0));
    for (const [gid] of archived.slice(RECORD_LIMIT)) delete next[gid];
  }

  return next ?? records;
}

/**
 * 把查到的文件名和链接并进档案。
 * 没查到名字时保留已有的；已有链接时保留已有的（新建任务时记下的才是原始链接）；
 * 档案不存在时什么都不做。
 */
export function mergeMeta(
  records: TaskRecords,
  gid: string,
  meta: { name: string | null; uris: string[] },
): TaskRecords {
  const current = records[gid];
  if (!current) return records;
  const name = meta.name ?? current.name;
  const uris = current.uris.length > 0 ? current.uris : meta.uris;
  if (current.name === name && sameList(current.uris, uris)) return records;
  return { ...records, [gid]: { ...current, name, uris } };
}

/** 记下新建任务时的原始链接和“另存为”文件名。档案还不存在（任务还没出现在快照里）时先建一个。 */
export function setLinks(
  records: TaskRecords,
  gid: string,
  uris: string[],
  now: number,
  out: string | null = null,
): TaskRecords {
  const current = records[gid];
  if (current && sameList(current.uris, uris) && current.out === out) return records;
  const record: TaskRecord = current
    ? { ...current, uris, out }
    : { addedAt: now, finishedAt: null, name: null, uris, out, task: null };
  return { ...records, [gid]: record };
}

export function dropRecord(records: TaskRecords, gid: string): TaskRecords {
  if (!(gid in records)) return records;
  const next = { ...records };
  delete next[gid];
  return next;
}

/** 清掉所有已结束的档案。 */
export function dropFinished(records: TaskRecords): TaskRecords {
  let next: TaskRecords | null = null;
  for (const [gid, record] of Object.entries(records)) {
    if (record.task !== null) {
      next ??= { ...records };
      delete next[gid];
    }
  }
  return next ?? records;
}

/** 链接里的文件名：路径的最后一段；没有路径时用主机名；磁力链接没有文件名。 */
export function nameFromUri(uri: string): string {
  try {
    const url = new URL(uri);
    if (url.protocol === 'magnet:') return '';
    const segment = url.pathname.split('/').filter(Boolean).pop();
    return segment ? decodeURIComponent(segment) : url.hostname;
  } catch {
    return '';
  }
}

function asRecord(value: unknown): TaskRecord | null {
  if (value === null || typeof value !== 'object') return null;
  const { addedAt, finishedAt, name, uris, out, task } = value as Partial<TaskRecord>;
  const valid =
    Number.isFinite(addedAt) &&
    (finishedAt === null || Number.isFinite(finishedAt)) &&
    (name === null || typeof name === 'string') &&
    Array.isArray(uris) &&
    uris.every((uri) => typeof uri === 'string') &&
    (out === null || out === undefined || typeof out === 'string') &&
    (task === null || (typeof task === 'object' && typeof task.gid === 'string'));
  if (!valid) return null;
  return {
    addedAt: addedAt as number,
    finishedAt: finishedAt ?? null,
    name: name ?? null,
    uris: uris as string[],
    out: out ?? null,
    task: task ?? null,
  };
}

/** 读本地存储里的档案。存储不可用或内容损坏时返回空档案。 */
export function loadRecords(): TaskRecords {
  try {
    const text = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (!text) return {};
    const parsed: unknown = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const records: TaskRecords = {};
    for (const [gid, value] of Object.entries(parsed)) {
      const record = asRecord(value);
      if (record) records[gid] = record;
    }
    return records;
  } catch {
    return {};
  }
}

/** 写回本地存储。存不了（空间已满等）时档案只在内存里，不影响使用。 */
export function saveRecords(records: TaskRecords): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(records));
  } catch {
    // 忽略
  }
}
