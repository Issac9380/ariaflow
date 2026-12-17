import { invoke } from '@tauri-apps/api/core';
import type { Aria2File, EngineInfo, Settings, TorrentFile } from './types';

/** 白名单里的 aria2 方法名（不带 `aria2.` 前缀）。 */
export type RpcMethod =
  | 'addUri'
  | 'addTorrent'
  | 'addMetalink'
  | 'remove'
  | 'forceRemove'
  | 'pause'
  | 'pauseAll'
  | 'unpause'
  | 'unpauseAll'
  | 'tellStatus'
  | 'tellActive'
  | 'tellWaiting'
  | 'tellStopped'
  | 'getUris'
  | 'getFiles'
  | 'getPeers'
  | 'getServers'
  | 'getGlobalStat'
  | 'getGlobalOption'
  | 'changeGlobalOption'
  | 'getOption'
  | 'changeOption'
  | 'purgeDownloadResult'
  | 'removeDownloadResult'
  | 'getSessionInfo'
  | 'getVersion';

/** 把任何抛出物变成一句可以显示的话。 */
export function toMessage(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  if (error !== null && typeof error === 'object' && 'message' in error) {
    const message = (error as { message: unknown }).message;
    if (typeof message === 'string') return message;
  }
  return String(error);
}

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (error) {
    throw new Error(toMessage(error));
  }
}

/** 调白名单里的 aria2 方法。Rust 端补密钥并转发，前端不接触密钥。 */
export function rpc<T = unknown>(method: RpcMethod, params: unknown[] = []): Promise<T> {
  return call<T>('rpc', { method: `aria2.${method}`, params });
}

export function getFiles(gid: string): Promise<Aria2File[]> {
  return rpc<Aria2File[]>('getFiles', [gid]);
}

export function getSettings(): Promise<Settings> {
  return call<Settings>('get_settings');
}

export function saveSettings(settings: Settings): Promise<void> {
  return call<void>('save_settings', { settings });
}

export function pickTorrent(): Promise<TorrentFile | null> {
  return call<TorrentFile | null>('pick_torrent');
}

export function pickDirectory(): Promise<string | null> {
  return call<string | null>('pick_directory');
}

export function openPath(path: string, reveal: boolean): Promise<void> {
  return call<void>('open_path', { path, reveal });
}

export function engineInfo(): Promise<EngineInfo> {
  return call<EngineInfo>('engine_info');
}

/** 让后端重新启动下载引擎，不用重启应用。 */
export function restartEngine(): Promise<void> {
  return call<void>('restart_engine');
}

/** 更新安装前让 aria2 存一次会话；aria2 继续下载，安装没发生时什么都不受影响。 */
export function prepareUpdate(): Promise<void> {
  return call<void>('prepare_update');
}
