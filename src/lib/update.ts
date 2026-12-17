import { check, type Update } from '@tauri-apps/plugin-updater';
import { useSyncExternalStore } from 'react';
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

let state: UpdateState = IDLE;
/** 检查到的更新；下载和安装都用它。 */
let held: Update | null = null;
let checks = 0;
const listeners = new Set<() => void>();

function setState(next: UpdateState): void {
  state = next;
  for (const listener of listeners) listener();
}

function busy(): boolean {
  return state.status === 'downloading' || state.status === 'installing';
}

async function checkForUpdate(): Promise<void> {
  // 下载或安装途中不再发起新的检查：那会关掉正在用的更新句柄
  if (busy()) return;
  const previous = held;
  held = null;
  void previous?.close().catch(() => {});
  const ticket = (checks += 1);

  setState({ ...IDLE, status: 'checking' });
  try {
    const found = await check();
    if (ticket !== checks) {
      // 期间又发起了一次检查，结果以最后一次为准
      void found?.close().catch(() => {});
      return;
    }
    if (!found) {
      setState({ ...IDLE, status: 'upToDate' });
      return;
    }
    held = found;
    setState({
      ...IDLE,
      status: 'available',
      version: found.version,
      notes: found.body ?? null,
    });
  } catch (error) {
    if (ticket === checks) setState({ ...IDLE, status: 'error', error: toMessage(error) });
  }
}

async function install(): Promise<void> {
  const found = held;
  if (!found || busy()) return;

  setState({ ...state, status: 'downloading', downloaded: 0, total: null, error: null });
  try {
    await found.download((event) => {
      if (event.event === 'Started') {
        const contentLength = event.data.contentLength;
        setState({ ...state, total: typeof contentLength === 'number' ? contentLength : null });
      } else if (event.event === 'Progress') {
        setState({ ...state, downloaded: state.downloaded + event.data.chunkLength });
      }
    });
    setState({ ...state, status: 'installing' });
    // 让 aria2 先存一次会话；它继续下载，安装没发生时不留下任何痕迹
    await prepareUpdate().catch(() => {});
    await found.install({ restartAfterInstall: true });
  } catch (error) {
    // 句柄留着：关掉提权弹窗之类的失败之后还能再点一次“下载并安装”
    setState({ ...state, status: 'error', error: toMessage(error) });
  }
}

/**
 * 自动更新：检查、下载并安装。
 *
 * 状态放在模块里，不跟着设置页的挂载走：下载到一半切到别的页面不会被打断，
 * 回来时进度还在。
 *
 * Windows 上启动安装器后应用就退出了，安装器装完再把应用拉起来
 * （`restartAfterInstall` 默认为 true，这里写明）。所以不需要另外的重启命令，
 * 走到 `installing` 之后界面只需要说明“会自动重启”。
 */
export const updateStore = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  getSnapshot(): UpdateState {
    return state;
  },
  check: checkForUpdate,
  install,
};

export function useUpdate(): Updater {
  const current = useSyncExternalStore(updateStore.subscribe, updateStore.getSnapshot);
  return { state: current, check: checkForUpdate, install };
}
