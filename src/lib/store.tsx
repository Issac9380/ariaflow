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
import type { Aria2Task, EngineInfo, Settings, StateSnapshot, TaskViews, Toast } from './types';

const HISTORY_SECONDS = 60;
const MAX_TOASTS = 4;
const TOAST_MS: Record<Toast['kind'], number> = { info: 5000, error: 9000 };
const STOPPED_LIMIT = 200;

const EMPTY_VIEWS: TaskViews = { downloading: [], waiting: [], completed: [], failed: [] };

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
  /** 只对链接类任务有效：按原链接重新新建一个任务。 */
  retry(gid: string): Promise<void>;
  /** 清除全部已结束记录。 */
  purge(): Promise<void>;
  openPath(path: string, reveal: boolean): Promise<void>;
  saveSettings(settings: Settings): Promise<void>;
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
  const [names, setNames] = useState<Record<string, string>>({});
  const [speedHistory, setSpeedHistory] = useState<{ down: number; up: number }[]>([]);
  const [engineInfo, setEngineInfo] = useState<EngineInfo | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);

  const snapshotRef = useRef<StateSnapshot | null>(null);
  const askedNames = useRef(new Set<string>());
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

  // 给没有名字的任务按 gid 查一次文件列表，缓存第一个文件的文件名
  useEffect(() => {
    if (!snapshot) return;
    const all: Aria2Task[] = [...snapshot.active, ...snapshot.waiting, ...snapshot.stopped];
    const present = new Set(all.map((task) => task.gid));

    setNames((previous) => {
      let changed = false;
      const next = { ...previous };
      for (const gid of Object.keys(next)) {
        if (!present.has(gid)) {
          delete next[gid];
          changed = true;
        }
      }
      return changed ? next : previous;
    });
    for (const gid of askedNames.current) {
      if (!present.has(gid)) askedNames.current.delete(gid);
    }

    for (const task of all) {
      if (task.bittorrent?.info?.name || askedNames.current.has(task.gid)) continue;
      askedNames.current.add(task.gid);
      api
        .getFiles(task.gid)
        .then((files) => {
          const path = files[0]?.path;
          const name = path ? basename(path) : '';
          if (!name) return;
          setNames((previous) =>
            previous[task.gid] === name ? previous : { ...previous, [task.gid]: name },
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
          pushToast('info', translate('toast.removed'));
        }),
      removeRecord: (gid) =>
        run(async () => {
          await api.rpc('removeDownloadResult', [gid]);
          pushToast('info', translate('toast.recordRemoved'));
        }),
      retry: (gid) =>
        run(async () => {
          const current = snapshotRef.current;
          const raw = current
            ? [...current.active, ...current.waiting, ...current.stopped].find(
                (task) => task.gid === gid,
              )
            : undefined;
          if (!raw) throw new Error(translate('toast.taskNotFound'));
          if (raw.bittorrent) throw new Error(translate('toast.retryUnsupported'));

          const uris = await api.rpc<{ uri: string; status: string }[]>('getUris', [gid]);
          const used = uris.filter((item) => item.status === 'used').map((item) => item.uri);
          const list = used.length > 0 ? used : uris.map((item) => item.uri);
          if (list.length === 0) throw new Error(translate('toast.retryNoUri'));

          const options: Record<string, string> = {};
          if (raw.dir) options.dir = raw.dir;
          await api.rpc('addUri', [list, options]);
          pushToast('info', translate('toast.retried'));
        }),
      purge: () =>
        run(async () => {
          await api.rpc('purgeDownloadResult');
          pushToast('info', translate('toast.purged'));
        }),
      openPath: (path, reveal) =>
        run(async () => {
          await api.openPath(path, reveal);
        }),
      saveSettings: (next) =>
        run(async () => {
          await api.saveSettings(next);
          setSettings(next);
          pushToast('info', translate('toast.settingsSaved'));
        }),
    }),
    [run, pushToast],
  );

  const tasks = useMemo(
    () => (snapshot ? partition(snapshot, names) : EMPTY_VIEWS),
    [snapshot, names],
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

/** 已结束列表是否已经到 200 条的上限（需要提示只显示最近 200 条）。 */
export function stoppedAtLimit(snapshot: StateSnapshot | null): boolean {
  // poller 用 numStopped 算偏移：超过 200 条才会截断，正好 200 条时一条都没丢
  return snapshot !== null && Number(snapshot.stat.numStopped) > STOPPED_LIMIT;
}
