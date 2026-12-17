export type TaskStatus = 'active' | 'waiting' | 'paused' | 'error' | 'complete' | 'removed';

export interface Aria2File {
  index: number;
  path: string;
  length: string;
  completedLength: string;
  selected: string;
  uris: { uri: string; status: string }[];
}

export interface Aria2Task {
  gid: string;
  status: TaskStatus;
  totalLength: string;
  completedLength: string;
  uploadLength: string;
  downloadSpeed: string;
  uploadSpeed: string;
  connections: string;
  numSeeders?: string;
  seeder?: string;
  dir: string;
  errorCode?: string;
  errorMessage?: string;
  following?: string;
  belongsTo?: string;
  infoHash?: string;
  infoName?: string;
  numPieces?: string;
  pieceLength?: string;
  bittorrent?: { info?: { name?: string }; mode?: string };
}

export interface GlobalStat {
  downloadSpeed: string;
  uploadSpeed: string;
  numActive: string;
  numWaiting: string;
  numStopped: string;
  numStoppedTotal?: string;
}

export interface StateSnapshot {
  connected: boolean;
  /** aria2 正在启动。 */
  starting: boolean;
  error: string | null;
  active: Aria2Task[];
  waiting: Aria2Task[];
  stopped: Aria2Task[];
  stat: GlobalStat;
}

export interface Settings {
  downloadDir: string;
  maxConcurrent: number;
  maxConnections: number;
  maxOverallDownloadLimit: number;
  maxOverallUploadLimit: number;
  theme: 'system' | 'dark' | 'light';
  language: 'auto' | 'zh' | 'en';
  minimizeToTray: boolean;
}

export interface EngineInfo {
  version: string;
  port: number;
  pid: number;
  running: boolean;
}

export interface TorrentFile {
  name: string;
  dataBase64: string;
}

// 界面用的任务模型：数字已从字符串转成 number，名字已解析
export interface Task {
  gid: string;
  status: TaskStatus;
  name: string;
  total: number;
  completed: number;
  uploaded: number;
  downloadSpeed: number;
  uploadSpeed: number;
  connections: number;
  seeders: number | null;
  seeding: boolean;
  dir: string;
  errorMessage: string | null;
  addedOn: number | null;
  completedOn: number | null;
  isTorrent: boolean;
  /** 种子已经拿到元数据（aria2 报告了 bittorrent）；只有磁力链接、还没拿到时为 false。 */
  hasMetadata: boolean;
  infoHash: string | null;
}

export interface TaskViews {
  downloading: Task[];
  waiting: Task[];
  completed: Task[];
  failed: Task[];
}

export interface Toast {
  id: string;
  kind: 'info' | 'error';
  text: string;
}

export type ViewKey = keyof TaskViews | 'settings';

export type Lang = 'zh' | 'en';
