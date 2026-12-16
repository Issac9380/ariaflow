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

/** 当前时刻，Unix 秒。 */
function now(): number {
  return Math.floor(Date.now() / 1000);
}

function findTask(snapshot: StateSnapshot | null, gid: string): Aria2Task | null {
  if (!snapshot) return null;
  const all = [...snapshot.active, ...snapshot.waiting, ...snapshot.stopped];
  return all.find((task) => task.gid === gid) ?? null;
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
  /** `quiet` 为真时不弹“设置已保存”（主题、语言这类随手切换）。 */
  saveSettings(settings: Settings, quiet?: boolean): Promise<void>;
  /** 记下新建任务时的原始链接和“另存为”文件名，重试时用。 */
  rememberLinks(gid: string, uris: string[], out: string | null): void;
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
  actions: EngineActions;
}

const EngineContext = createContext<EngineContext | null>(null);

export function EngineProvider({ children }: { children: ReactNode }) {
  const [snapshot, setSnapshot] = useState<StateSnapshot | null>(null);
  const [settings, setSettings] = useState<Settings>(defaultSettings);
  const [records, setRecords] = useState<TaskRecords>(loadRecords);
  const [speedHistory, setSpeedHistory] = useState<{ down: number; up: number }[]>([]);
  const [engineInfo, setEngineInfo] = useState<EngineInfo | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);

  const snapshotRef = useRef<StateSnapshot | null>(null);
  const recordsRef = useRef<TaskRecords>(records);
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

  const pushToast = useCallback(
    (kind: Toast['kind'], text: string): void => {
      const id = crypto.randomUUID();
      setToasts((list) => [...list.slice(-(MAX_TOASTS - 1)), { id, kind, text }]);
      timers.current.set(id, window.setTimeout(() => dismissToast(id), TOAST_MS[kind]));
    },
    [dismissToast],
  );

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
        if (!cancelled) setSettings(loaded);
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
    const live: Aria2Task[] = [...snapshot.active, ...snapshot.waiting, ...snapshot.stopped];
    const present = new Set(live.map((task) => task.gid));
    const stamp = now();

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
          } catch {
            // 正在下载的任务可能因为联系 tracker 超时而卡住，退回强制移除
            await api.rpc('forceRemove', [gid]);
          }
          // 只移除任务的话，它会留在 aria2 的已结束列表里
          await api.rpc('removeDownloadResult', [gid]).catch(() => {});
          pushToast('info', translate('toast.removed'));
        }),
      removeRecord: (gid) =>
        run(async () => {
          // 档案里的任务 aria2 已经不认识了，这时只需要删档案
          await api.rpc('removeDownloadResult', [gid]).catch(() => {});
          setRecords((previous) => dropRecord(previous, gid));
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
          await api.rpc('addUri', [uris, options]);
          // 旧的失败记录连同档案一起清掉，列表里只留新的那个
          await api.rpc('removeDownloadResult', [gid]).catch(() => {});
          setRecords((previous) => dropRecord(previous, gid));
          pushToast('info', translate('toast.retried'));
        }),
      purge: () =>
        run(async () => {
          await api.rpc('purgeDownloadResult');
          setRecords((previous) => dropFinished(previous));
          pushToast('info', translate('toast.purged'));
        }),
      openPath: (path, reveal) =>
        run(async () => {
          await api.openPath(path, reveal);
        }),
      saveSettings: (next, quiet = false) =>
        run(async () => {
          await api.saveSettings(next);
          setSettings(next);
          if (!quiet) pushToast('info', translate('toast.settingsSaved'));
        }),
      rememberLinks: (gid, uris, out) => {
        const stamp = now();
        setRecords((previous) => setLinks(previous, gid, uris, stamp, out));
      },
    }),
    [run, pushToast],
  );

  const tasks = useMemo(
    () => (snapshot ? partition(snapshot, records) : EMPTY_VIEWS),
    [snapshot, records],
  );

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
      actions,
    }),
    [snapshot, settings, tasks, speedHistory, engineInfo, toasts, pushToast, dismissToast, actions],
  );

  return <EngineContext.Provider value={value}>{children}</EngineContext.Provider>;
}

export function useEngine(): EngineContext {
  const context = useContext(EngineContext);
  if (!context) throw new Error('useEngine must be used inside EngineProvider');
  return context;
}
