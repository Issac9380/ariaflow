import { check, type Update } from '@tauri-apps/plugin-updater';
import { useCallback, useEffect, useRef, useState } from 'react';
import { prepareUpdate, toMessage } from './api';

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'upToDate'
  | 'available'
  | 'downloading'
  | 'installing'
  | 'error';

export interface UpdateState {
  status: UpdateStatus;
  /** 更新源上发布的新版本号。 */
  version: string | null;
  notes: string | null;
  downloaded: number;
  /** 安装包大小；更新源没给时为 null。 */
  total: number | null;
  error: string | null;
}

export interface Updater {
  state: UpdateState;
  check(): Promise<void>;
  install(): Promise<void>;
}

const IDLE: UpdateState = {
  status: 'idle',
  version: null,
  notes: null,
  downloaded: 0,
  total: null,
  error: null,
};

/**
 * 自动更新：检查、下载并安装。
 *
 * Windows 上启动安装器后应用就退出了，安装器装完再把应用拉起来
 * （`restartAfterInstall` 默认为 true，这里写明）。所以不需要另外的重启命令，
 * 走到 `installing` 之后界面只需要说明“会自动重启”。
 *
 * 应用退出时不会走正常的退出流程，aria2 来不及存会话，所以安装器启动前先停掉它。
 * 下载安装包期间 aria2 照常工作。
 */
export function useUpdate(): Updater {
  const [state, setState] = useState<UpdateState>(IDLE);
  const update = useRef<Update | null>(null);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const held = update.current;
      update.current = null;
      void held?.close().catch(() => {});
    };
  }, []);

  const checkForUpdate = useCallback(async (): Promise<void> => {
    const held = update.current;
    update.current = null;
    void held?.close().catch(() => {});

    setState({ ...IDLE, status: 'checking' });
    try {
      const found = await check();
      if (!mounted.current) {
        void found?.close().catch(() => {});
        return;
      }
      if (!found) {
        setState({ ...IDLE, status: 'upToDate' });
        return;
      }
      update.current = found;
      setState({
        ...IDLE,
        status: 'available',
        version: found.version,
        notes: found.body ?? null,
      });
    } catch (error) {
      if (mounted.current) setState({ ...IDLE, status: 'error', error: toMessage(error) });
    }
  }, []);

  const install = useCallback(async (): Promise<void> => {
    const found = update.current;
    if (!found) return;

    setState((previous) => ({
      ...previous,
      status: 'downloading',
      downloaded: 0,
      total: null,
      error: null,
    }));

    try {
      await found.download((event) => {
        if (!mounted.current) return;
        if (event.event === 'Started') {
          const contentLength = event.data.contentLength;
          setState((previous) => ({
            ...previous,
            total: typeof contentLength === 'number' ? contentLength : null,
          }));
        } else if (event.event === 'Progress') {
          setState((previous) => ({
            ...previous,
            downloaded: previous.downloaded + event.data.chunkLength,
          }));
        }
      });
      if (!mounted.current) return;
      setState((previous) => ({ ...previous, status: 'installing' }));
      // 停不掉也没关系：应用退出时系统会结束 aria2c
      await prepareUpdate().catch(() => {});
      await found.install({ restartAfterInstall: true });
    } catch (error) {
      if (mounted.current) {
        setState((previous) => ({ ...previous, status: 'error', error: toMessage(error) }));
      }
    }
  }, []);

  return { state, check: checkForUpdate, install };
}
