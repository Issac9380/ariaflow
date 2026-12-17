import { listen } from '@tauri-apps/api/event';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { translate } from '../i18n';
import * as api from './api';
import { basename, partition } from './aria2';
import {
  dropFinished,
  dropRecord,
  loadRecords,
  mergeMeta,
  nameFromUri,
  saveRecords,
  setLinks,
  updateRecords,
  type TaskRecords,
} from './records';
import type { Aria2Task, EngineInfo, Settings, StateSnapshot, TaskViews, Toast } from './types';

const HISTORY_SECONDS = 60;
const MAX_TOASTS = 4;
const TOAST_MS: Record<Toast['kind'], number> = { info: 5000, error: 9000 };

const EMPTY_VIEWS: TaskViews = { downloading: [], waiting: [], completed: [], failed: [] };

const STOPPED: ReadonlySet<string> = new Set(['complete', 'error', 'removed']);

/** 当前时刻，Unix 秒。 */
function now(): number {
  return Math.floor(Date.now() / 1000);
}

function findTask(snapshot: StateSnapshot | null, gid: string): Aria2Task | null {
  if (!snapshot) return null;
  const all = [...snapshot.active, ...snapshot.waiting, ...snapshot.stopped];
  return all.find((task) => task.gid === gid) ?? null;
}

/** 快照里没有的任务，或已经结束的任务。 */
function isStopped(task: Aria2Task | null): boolean {
  return task === null || STOPPED.has(task.status);
}

/** 隐藏用户刚删掉、但快照里还看得到的任务。 */
function withoutDropped(snapshot: StateSnapshot, dropped: ReadonlySet<string>): StateSnapshot {
  if (dropped.size === 0) return snapshot;
  const keep = (task: Aria2Task): boolean => !dropped.has(task.gid);
  return {
    ...snapshot,
    active: snapshot.active.filter(keep),
    waiting: snapshot.waiting.filter(keep),
    stopped: snapshot.stopped.filter(keep),
  };
}

/** 读设置之前的占位；后端返回后立即被替换。 */
export const defaultSettings: Settings = {
  downloadDir: '',
  maxConcurrent: 5,
  maxConnections: 16,
  maxOverallDownloadLimit: 0,
  maxOverallUploadLimit: 0,
  theme: 'dark',
  language: 'auto',
  minimizeToTray: true,
};

/**
 * 读设置之前的占位，主题跟着页面已经画好的样子走。
 * 窗口在页面加载前就按保存的主题上色（见 src-tauri/src/lib.rs 的 `theme_script`）；
 * 占位若从别的值开始，React 挂载时会把页面翻回去一下，再被真正的设置翻回来。
 */
function paintedSettings(): Settings {
  const dark = document.documentElement.classList.contains('dark');
  return { ...defaultSettings, theme: dark ? 'dark' : 'light' };
}

export interface EngineActions {
  pause(gid: string): Promise<void>;
  resume(gid: string): Promise<void>;
  /** 停止并从队列移除，不删除磁盘上的文件。 */
  remove(gid: string): Promise<void>;
  /** 只删已结束任务的记录。 */
  removeRecord(gid: string): Promise<void>;
  /** 按原链接重新新建一个任务。 */
  retry(gid: string): Promise<void>;
  /** 清除全部已结束记录。 */
  purge(): Promise<void>;
  openPath(path: string, reveal: boolean): Promise<void>;
  /** 引擎没连上时重新启动它，不用重启应用。 */
  restartEngine(): Promise<void>;
  /** 只改传入的字段，其余沿用最新保存的值。`quiet` 为真时不弹“设置已保存”（主题、语言这类随手切换）。 */
  saveSettings(patch: Partial<Settings>, quiet?: boolean): Promise<void>;
  /** 记下新建任务时的原始链接和“另存为”文件名，重试时用。 */
  rememberLinks(gid: string, uris: string[], out: string | null): void;
  /** 焦点或指针停在提示条上时暂停倒计时，移开后重新计时。 */
  holdToast(id: string): void;
  releaseToast(id: string, kind: Toast['kind']): void;
}

export interface EngineContext {
  snapshot: StateSnapshot | null;
  settings: Settings;
  tasks: TaskViews;
  /** 最近 60 个采样，每个采样是一秒的下载和上传速度（字节/秒）。 */
  speedHistory: { down: number; up: number }[];
  engineInfo: EngineInfo | null;
  toasts: Toast[];
  pushToast(kind: Toast['kind'], text: string): void;
  dismissToast(id: string): void;
  holdToast(id: string): void;
  releaseToast(id: string, kind: Toast['kind']): void;
  actions: EngineActions;
}

const EngineContext = createContext<EngineContext | null>(null);

export function EngineProvider({ children }: { children: ReactNode }) {
  const [snapshot, setSnapshot] = useState<StateSnapshot | null>(null);
  const [settings, setSettings] = useState<Settings>(paintedSettings);
  const [records, setRecords] = useState<TaskRecords>(loadRecords);
  const [speedHistory, setSpeedHistory] = useState<{ down: number; up: number }[]>([]);
  const [engineInfo, setEngineInfo] = useState<EngineInfo | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  /** 用户刚删掉的任务；aria2 还没清掉它们时快照里还看得到。 */
  const [dropped, setDropped] = useState<ReadonlySet<string>>(() => new Set());

  const snapshotRef = useRef<StateSnapshot | null>(null);
  const recordsRef = useRef<TaskRecords>(records);
  const settingsRef = useRef<Settings>(settings);
  const droppedRef = useRef<Set<string>>(new Set());
  /** 正在排队的设置保存；每一条都等前一条结束再发给后端。 */
  const saves = useRef<Promise<unknown>>(Promise.resolve());
  const askedMeta = useRef(new Set<string>());
  const missing = useRef(new Map<string, number>());
  const timers = useRef(new Map<string, number>());

  const dismissToast = useCallback((id: string): void => {
    const timer = timers.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timers.current.delete(id);
    }
    setToasts((list) => list.filter((toast) => toast.id !== id));
  }, []);

  const holdToast = useCallback((id: string): void => {
    const timer = timers.current.get(id);
    if (timer !== undefined) window.clearTimeout(timer);
  }, []);

  const releaseToast = useCallback(
    (id: string, kind: Toast['kind']): void => {
      const timer = timers.current.get(id);
      if (timer !== undefined) window.clearTimeout(timer);
      timers.current.set(id, window.setTimeout(() => dismissToast(id), TOAST_MS[kind]));
    },
    [dismissToast],
  );

  const pushToast = useCallback(
    (kind: Toast['kind'], text: string): void => {
      const id = crypto.randomUUID();
      setToasts((list) => [...list.slice(-(MAX_TOASTS - 1)), { id, kind, text }]);
      timers.current.set(id, window.setTimeout(() => dismissToast(id), TOAST_MS[kind]));
    },
    [dismissToast],
  );

  /** 隐藏一个任务，并删掉它的档案。 */
  const drop = useCallback((gid: string): void => {
    droppedRef.current.add(gid);
    setDropped(new Set(droppedRef.current));
    setRecords((previous) => dropRecord(previous, gid));
  }, []);

  const rememberLinks = useCallback((gid: string, uris: string[], out: string | null): void => {
    const stamp = now();
    setRecords((previous) => setLinks(previous, gid, uris, stamp, out));
  }, []);

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending.values()) window.clearTimeout(timer);
      pending.clear();
    };
  }, []);

  // 订阅 Rust 每秒推送的快照
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let cancelled = false;

    listen<StateSnapshot>('aria2://state', (event) => {
      snapshotRef.current = event.payload;
      setSnapshot(event.payload);
    })
      .then((stop) => {
        if (cancelled) stop();
        else unlisten = stop;
      })
      .catch((error: unknown) => {
        pushToast('error', api.toMessage(error));
      });

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [pushToast]);

  // 启动时读设置
  useEffect(() => {
    let cancelled = false;
    api
      .getSettings()
      .then((loaded) => {
        if (cancelled) return;
        settingsRef.current = loaded;
        setSettings(loaded);
      })
      .catch((error: unknown) => {
        if (!cancelled) pushToast('error', api.toMessage(error));
      });
    return () => {
      cancelled = true;
    };
  }, [pushToast]);

  // 引擎连上时读一次版本和端口
  const connected = snapshot?.connected ?? false;
  useEffect(() => {
    if (!connected) return;
    let cancelled = false;
    api
      .engineInfo()
      .then((info) => {
        if (!cancelled) setEngineInfo(info);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [connected]);

  // 速度采样：连上才记，断开时图表停住
  useEffect(() => {
    if (!snapshot?.connected) return;
    const down = Number(snapshot.stat.downloadSpeed) || 0;
    const up = Number(snapshot.stat.uploadSpeed) || 0;
    setSpeedHistory((list) => [...list.slice(-(HISTORY_SECONDS - 1)), { down, up }]);
  }, [snapshot]);

  // 档案：记下每个任务出现和结束的时刻，存到本地
  useEffect(() => {
    recordsRef.current = records;
    saveRecords(records);
  }, [records]);

  // 档案跟着快照更新；没有名字的任务按 gid 查一次文件列表，把文件名和链接并进档案
  useEffect(() => {
    // 没连上时列表是空的，不代表任务不在了
    if (!snapshot?.connected) return;
    const all: Aria2Task[] = [...snapshot.active, ...snapshot.waiting, ...snapshot.stopped];
    const present = new Set(all.map((task) => task.gid));
    const stamp = now();

    // 用户刚删掉的任务：aria2 还没把它从已结束列表里清掉时，快照里还看得到它。
    // 不为它建档案；等它从快照里消失就忘掉。
    const hidden = droppedRef.current;
    for (const gid of hidden) {
      if (!present.has(gid)) hidden.delete(gid);
    }
    if (hidden.size !== dropped.size) setDropped(new Set(hidden));
    const live = all.filter((task) => !hidden.has(task.gid));

    // 快照是分三次查询拼起来的，任务在两次查询之间换队列时会漏掉一次。连续两次不在才算不在。
    const current = recordsRef.current;
    for (const gid of missing.current.keys()) {
      if (!current[gid]) missing.current.delete(gid);
    }
    for (const gid of Object.keys(current)) {
      if (present.has(gid)) missing.current.delete(gid);
      else missing.current.set(gid, (missing.current.get(gid) ?? 0) + 1);
    }
    const gone = Object.keys(current).filter((gid) => (missing.current.get(gid) ?? 0) >= 2);

    setRecords((previous) => updateRecords(previous, live, stamp, gone));

    for (const gid of askedMeta.current) {
      if (!present.has(gid)) askedMeta.current.delete(gid);
    }

    for (const task of live) {
      if (task.bittorrent?.info?.name || askedMeta.current.has(task.gid)) continue;
      askedMeta.current.add(task.gid);
      api
        .getFiles(task.gid)
        .then((files) => {
          const uris = files.flatMap((file) => file.uris.map((item) => item.uri));
          const path = files[0]?.path;
          const name = (path ? basename(path) : '') || nameFromUri(uris[0] ?? '');
          setRecords((previous) =>
            mergeMeta(previous, task.gid, { name: name || null, uris }),
          );
        })
        .catch(() => {});
    }
  }, [snapshot]);

  // 动作：失败一律进提示队列，不向外抛
  const run = useCallback(
    async (task: () => Promise<void>): Promise<void> => {
      try {
        await task();
      } catch (error) {
        pushToast('error', api.toMessage(error));
      }
    },
    [pushToast],
  );

  const actions = useMemo<EngineActions>(
    () => ({
      pause: (gid) =>
        run(async () => {
          await api.rpc('pause', [gid]);
          pushToast('info', translate('toast.paused'));
        }),
      resume: (gid) =>
        run(async () => {
          await api.rpc('unpause', [gid]);
          pushToast('info', translate('toast.resumed'));
        }),
      remove: (gid) =>
        run(async () => {
          try {
            await api.rpc('remove', [gid]);
          } catch (error) {
            if (snapshotRef.current && !snapshotRef.current.connected) throw error;
            if (!isStopped(findTask(snapshotRef.current, gid))) {
              try {
                // 正在下载的任务可能因为联系 tracker 超时而卡住，退回强制移除
                await api.rpc('forceRemove', [gid]);
              } catch (forceError) {
                // 任务刚好结束：快照还停在“下载中”，再查一次真实状态
                const latest = await api
                  .rpc<Aria2Task>('tellStatus', [gid, ['status']])
                  .catch(() => null);
                if (latest === null || !STOPPED.has(latest.status)) throw forceError;
              }
            }
          }
          // 只移除任务的话，它会留在 aria2 的已结束列表里
          await api.rpc('removeDownloadResult', [gid]).catch(() => {});
          drop(gid);
          pushToast('info', translate('toast.removed'));
        }),
      removeRecord: (gid) =>
        run(async () => {
          // 档案里的任务 aria2 已经不认识了，这时只需要删档案
          await api.rpc('removeDownloadResult', [gid]).catch(() => {});
          drop(gid);
          pushToast('info', translate('toast.recordRemoved'));
        }),
      retry: (gid) =>
        run(async () => {
          const record = recordsRef.current[gid];
          const raw = findTask(snapshotRef.current, gid) ?? record?.task ?? null;
          if (!raw) throw new Error(translate('toast.taskNotFound'));
          // 已经拿到元数据的种子只能重新添加种子文件，这里不支持
          if (raw.bittorrent) throw new Error(translate('toast.retryUnsupported'));

          let uris = record?.uris ?? [];
          if (uris.length === 0) {
            // 档案里没有链接（任务在有档案之前就有）：现查一次
            const files = await api.getFiles(gid).catch(() => []);
            uris = files.flatMap((file) => file.uris.map((item) => item.uri));
          }
          if (uris.length === 0) throw new Error(translate('toast.retryNoUri'));

          const options: Record<string, string> = {};
          if (raw.dir) options.dir = raw.dir;
          if (record?.out) options.out = record.out;
          const newGid = await api.rpc<string>('addUri', [uris, options]);
          // 新任务沿用原来的链接和“另存为”文件名，再重试一次也不会丢
          rememberLinks(newGid, uris, record?.out ?? null);
          // 旧的失败记录连同档案一起清掉，列表里只留新的那个
          await api.rpc('removeDownloadResult', [gid]).catch(() => {});
          drop(gid);
          pushToast('info', translate('toast.retried'));
        }),
      purge: () =>
        run(async () => {
          await api.rpc('purgeDownloadResult');
          for (const task of snapshotRef.current?.stopped ?? []) droppedRef.current.add(task.gid);
          setDropped(new Set(droppedRef.current));
          setRecords((previous) => dropFinished(previous));
          pushToast('info', translate('toast.purged'));
        }),
      openPath: (path, reveal) =>
        run(async () => {
          await api.openPath(path, reveal);
        }),
      restartEngine: () =>
        run(async () => {
          await api.restartEngine();
          // 后端已经开始启动：不等下一秒的轮询，界面立刻显示“正在连接引擎”。
          setSnapshot((current) =>
            current && !current.connected ? { ...current, starting: true, error: null } : current,
          );
        }),
      saveSettings: (patch, quiet = false) =>
        run(async () => {
          // 合并到最新的设置上：连着改两项时，后一次保存不会把前一次改回去
          const next = { ...settingsRef.current, ...patch };
          settingsRef.current = next;
          setSettings(next);
          // 一条一条按顺序发给后端：两条同时在路上时，后端不保证先处理哪一条，
          // 先发的那条可能后写进文件，把后一条的改动盖掉
          const result = saves.current.then(
            () => api.saveSettings(next),
            () => api.saveSettings(next),
          );
          saves.current = result.catch(() => {});
          try {
            await result;
          } catch (error) {
            // 后端没写成时读回真实值，界面和文件保持一致
            const actual = await api.getSettings().catch(() => null);
            if (actual) {
              settingsRef.current = actual;
              setSettings(actual);
            }
            throw error;
          }
          if (!quiet) pushToast('info', translate('toast.settingsSaved'));
        }),
      rememberLinks,
      holdToast,
      releaseToast,
    }),
    [run, pushToast, drop, rememberLinks, holdToast, releaseToast],
  );

  const tasks = useMemo(() => {
    if (!snapshot) return EMPTY_VIEWS;
    return partition(withoutDropped(snapshot, droppedRef.current), records);
  }, [snapshot, records, dropped]);

  const value = useMemo<EngineContext>(
    () => ({
      snapshot,
      settings,
      tasks,
      speedHistory,
      engineInfo,
      toasts,
      pushToast,
      dismissToast,
      holdToast,
      releaseToast,
      actions,
    }),
    [
      snapshot,
      settings,
      tasks,
      speedHistory,
      engineInfo,
      toasts,
      pushToast,
      dismissToast,
      holdToast,
      releaseToast,
      actions,
    ],
  );

  return <EngineContext.Provider value={value}>{children}</EngineContext.Provider>;
}

export function useEngine(): EngineContext {
  const context = useContext(EngineContext);
  if (!context) throw new Error('useEngine must be used inside EngineProvider');
  return context;
}
