import { CircleAlert } from 'lucide-react';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useI18n, type Translate } from '../i18n';
import * as api from '../lib/api';
import { formatBytes, formatSpeed, percent } from '../lib/format';
import { useEngine } from '../lib/store';
import type { Aria2File, Aria2Task, Lang, Task } from '../lib/types';
import Drawer from './Drawer';
import StreamBar, { streamState } from './StreamBar';

interface Aria2Peer {
  peerId: string;
  ip: string;
  port: string;
  downloadSpeed: string;
  uploadSpeed: string;
  seeder: string;
}

interface Aria2Server {
  uri: string;
  currentUri: string;
  downloadSpeed: string;
  uploadSpeed: string;
}

interface Aria2ServerGroup {
  index: string;
  servers: Aria2Server[];
}

/**
 * aria2 1.37 的 tellStatus 没有 trackers 键：Tracker 列表在 bittorrent.announceList 里，
 * 外层每个元素是一个 tier，tier 里是这一层的 announce 地址。
 */
type Aria2Tracker = string[];

interface Aria2Status extends Aria2Task {
  bittorrent?: { info?: { name?: string }; mode?: string; announceList?: Aria2Tracker[] };
}

/** 详情页用到的键：带 keys 时 aria2 只返回 keys 里的键，files 每秒传输太重，不取。 */
const STATUS_KEYS = ['bittorrent', 'numPieces', 'pieceLength', 'errorCode', 'errorMessage'];

interface Detail {
  files: Aria2File[];
  peers: Aria2Peer[];
  servers: Aria2ServerGroup[];
  status: Aria2Status | null;
}

const EMPTY: Detail = { files: [], peers: [], servers: [], status: null };

type Tab = 'files' | 'connections' | 'trackers' | 'info';

const TABS: { key: Tab; label: string }[] = [
  { key: 'files', label: 'detail.tab.files' },
  { key: 'connections', label: 'detail.tab.connections' },
  { key: 'trackers', label: 'detail.tab.trackers' },
  { key: 'info', label: 'detail.tab.info' },
];

function num(value: string | undefined): number {
  const parsed = Number(value);
  return value !== undefined && value !== '' && Number.isFinite(parsed) ? parsed : 0;
}

async function quiet<T>(request: Promise<T>, fallback: T): Promise<T> {
  try {
    return await request;
  } catch {
    return fallback;
  }
}

function statusLabel(task: Task, t: Translate): string {
  switch (task.status) {
    case 'active':
      return t('task.status.active');
    case 'complete':
      return task.seeding ? t('task.status.seeding') : t('task.status.completed');
    case 'error':
      return t('task.status.failed');
    case 'paused':
      return t('task.status.paused');
    default:
      return t('task.status.waiting');
  }
}

function formatTime(seconds: number | null, language: Lang): string {
  if (seconds === null) return '—';
  return new Date(seconds * 1000).toLocaleString(language === 'zh' ? 'zh-CN' : 'en-US');
}

function FilesPanel({ files, archived }: { files: Aria2File[]; archived: boolean }) {
  const { t } = useI18n();
  if (files.length === 0) {
    return (
      <p className="px-4 py-6 text-[13px] text-text-2">
        {archived ? t('detail.files.archived') : t('detail.files.empty')}
      </p>
    );
  }

  const total = files.reduce((sum, file) => sum + num(file.length), 0);

  return (
    <>
      <p className="border-b border-line px-4 py-2 text-[12px] text-text-3 tabular-nums">
        {t('detail.files.count', { count: files.length, size: formatBytes(total) })}
      </p>
      <ul>
        {files.map((file) => {
          const skipped = file.selected === 'false';
          return (
            <li key={file.index} className="flex items-center gap-3 border-b border-line px-4 py-2">
              <span className="w-6 shrink-0 text-[12px] text-text-3 tabular-nums">
                {file.index}
              </span>
              <span
                className={`min-w-0 flex-1 truncate text-[14px] ${
                  skipped ? 'text-text-3' : 'text-text'
                }`}
                title={file.path}
              >
                {file.path}
              </span>
              {skipped ? (
                <span className="shrink-0 text-[12px] text-text-3">
                  {t('detail.files.unselected')}
                </span>
              ) : (
                <span className="shrink-0 text-[13px] text-text-2 tabular-nums">
                  {formatBytes(num(file.completedLength))} / {formatBytes(num(file.length))}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}

/** 节点和服务器列表的表头：三列，地址靠左，两个速度靠右。 */
function SpeedHeader() {
  const { t } = useI18n();
  return (
    <thead>
      <tr className="text-[12px] text-text-3">
        <th scope="col" className="px-4 py-1 text-left font-normal">
          {t('detail.column.name')}
        </th>
        <th scope="col" className="w-24 px-4 py-1 text-right font-normal">
          {t('detail.column.download')}
        </th>
        <th scope="col" className="w-24 px-4 py-1 text-right font-normal">
          {t('detail.column.upload')}
        </th>
      </tr>
    </thead>
  );
}

function ConnectionsPanel({ peers, servers }: { peers: Aria2Peer[]; servers: Aria2ServerGroup[] }) {
  const { t } = useI18n();
  const rows = servers.flatMap((group) => group.servers ?? []);

  return (
    <div>
      <h3 className="px-4 pt-3 pb-1 text-[12px] text-text-3">{t('detail.peers.title')}</h3>
      {peers.length === 0 ? (
        <p className="px-4 py-2 text-[13px] text-text-2">{t('detail.peers.empty')}</p>
      ) : (
        <table className="w-full table-fixed text-[13px] tabular-nums">
          <SpeedHeader />
          <tbody>
            {peers.map((peer, index) => (
              <tr key={`${peer.ip}:${peer.port}:${index}`} className="border-b border-line">
                <td
                  className="max-w-0 truncate px-4 py-2 text-text"
                  title={`${peer.ip}:${peer.port}`}
                >
                  {peer.ip}:{peer.port}
                  {peer.seeder === 'true' && (
                    <span className="ml-2 text-[12px] text-text-3">
                      {t('detail.peers.seeder')}
                    </span>
                  )}
                </td>
                <td className="px-4 py-2 text-right text-text-2">
                  {formatSpeed(num(peer.downloadSpeed))}
                </td>
                <td className="px-4 py-2 text-right text-text-2">
                  {formatSpeed(num(peer.uploadSpeed))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h3 className="px-4 pt-3 pb-1 text-[12px] text-text-3">{t('detail.servers.title')}</h3>
      {rows.length === 0 ? (
        <p className="px-4 py-2 text-[13px] text-text-2">{t('detail.servers.empty')}</p>
      ) : (
        <table className="w-full table-fixed text-[13px] tabular-nums">
          <SpeedHeader />
          <tbody>
            {rows.map((server, index) => {
              const uri = server.currentUri || server.uri;
              return (
                <tr key={`${uri}:${index}`} className="border-b border-line">
                  <td className="max-w-0 truncate px-4 py-2 text-text" title={uri}>
                    {uri}
                  </td>
                  <td className="px-4 py-2 text-right text-text-2">
                    {formatSpeed(num(server.downloadSpeed))}
                  </td>
                  <td className="px-4 py-2 text-right text-text-2">
                    {formatSpeed(num(server.uploadSpeed))}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

function TrackersPanel({ trackers }: { trackers: Aria2Tracker[] }) {
  const { t } = useI18n();
  const rows = trackers.flatMap((tier, index) =>
    tier.map((announce, position) => ({ announce, tier: index + 1, id: `${index}:${position}` })),
  );

  if (rows.length === 0) {
    return (
      <div className="px-4 py-6">
        <p className="text-[13px] text-text-2">{t('detail.trackers.empty')}</p>
        <p className="mt-1 text-[12px] text-text-3">{t('detail.trackers.hint')}</p>
      </div>
    );
  }

  return (
    <ul>
      {rows.map(({ announce, tier, id }) => (
        <li
          key={id}
          className="flex items-center gap-3 border-b border-line px-4 py-2"
        >
          <span className="min-w-0 flex-1 truncate text-[14px] text-text" title={announce}>
            {announce}
          </span>
          <span className="shrink-0 text-[12px] text-text-3 tabular-nums">
            {t('detail.trackers.tier', { tier })}
          </span>
        </li>
      ))}
    </ul>
  );
}

function InfoPanel({ task, status }: { task: Task; status: Aria2Status | null }) {
  const { t, language } = useI18n();

  const rows: [string, string][] = [
    [t('detail.info.status'), statusLabel(task, t)],
    [t('detail.info.gid'), task.gid],
    [t('detail.info.dir'), task.dir || '—'],
    [t('detail.info.total'), formatBytes(task.total)],
    [t('detail.info.completed'), formatBytes(task.completed)],
    [t('detail.info.uploaded'), formatBytes(task.uploaded)],
    [t('detail.info.ratio'), task.completed > 0 ? (task.uploaded / task.completed).toFixed(2) : '—'],
    [t('detail.info.connections'), String(task.connections)],
    [t('detail.info.seeders'), task.seeders === null ? '—' : String(task.seeders)],
    [
      t('detail.info.pieces'),
      status?.numPieces
        ? t('detail.info.pieces.value', {
            count: num(status.numPieces),
            size: formatBytes(num(status.pieceLength)),
          })
        : '—',
    ],
    [t('detail.info.hash'), task.infoHash ?? '—'],
    [t('detail.info.addedOn'), formatTime(task.addedOn, language)],
    [t('detail.info.completedOn'), formatTime(task.completedOn, language)],
  ];
  if (task.errorMessage) rows.push([t('detail.info.error'), task.errorMessage]);

  return (
    <dl className="px-4 py-1">
      {rows.map(([label, value]) => (
        <div
          key={label}
          className="grid grid-cols-[6.5rem_1fr] gap-3 border-b border-line py-2 last:border-b-0"
        >
          <dt className="text-[13px] text-text-2">{label}</dt>
          <dd className="min-w-0 text-[13px] break-words text-text tabular-nums" title={value}>
            {value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * 任务详情：文件、连接、Tracker、信息四个标签页。
 * 打开期间每秒（每次状态更新）重新拉取一次；任务不存在时各个请求各自失败，界面留空。
 */
export default function TaskDetail({ task, onClose }: { task: Task; onClose: () => void }) {
  const { snapshot } = useEngine();
  const { t } = useI18n();
  const [tab, setTab] = useState<Tab>('files');
  const [detail, setDetail] = useState<Detail>(EMPTY);
  const latest = useRef(0);
  const applied = useRef(0);
  const busyGid = useRef<string | null>(null);
  const mounted = useRef(true);
  const tabsId = useId();
  const gid = task.gid;
  // 重启后从档案恢复的任务 aria2 已经不认识了：查不到文件列表，也查不到连接
  const archived =
    snapshot !== null &&
    ![...snapshot.active, ...snapshot.waiting, ...snapshot.stopped].some(
      (item) => item.gid === gid,
    );

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // 换任务：清空旧内容，并让还在路上的旧请求作废
  useEffect(() => {
    setDetail(EMPTY);
    applied.current = (latest.current += 1);
  }, [gid]);

  useEffect(() => {
    // 同一个任务同一时刻只发一批，请求慢的时候不会越积越多
    if (!snapshot || archived || busyGid.current === gid) return;
    const id = (latest.current += 1);
    busyGid.current = gid;

    void Promise.all([
      quiet(api.getFiles(gid), [] as Aria2File[]),
      quiet(api.rpc<Aria2Peer[]>('getPeers', [gid]), [] as Aria2Peer[]),
      quiet(api.rpc<Aria2ServerGroup[]>('getServers', [gid]), [] as Aria2ServerGroup[]),
      quiet(api.rpc<Aria2Status>('tellStatus', [gid, STATUS_KEYS]), null),
    ]).then(([files, peers, servers, status]) => {
      if (busyGid.current === gid) busyGid.current = null;
      // 慢的批次不会被丢：只要比已经采用的批次新就采用；旧任务的结果一律不要
      if (mounted.current && id > applied.current) {
        applied.current = id;
        setDetail({ files, peers, servers, status });
      }
    });
  }, [snapshot, gid, archived]);

  const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const keys = TABS.map((item) => item.key);
    const current = keys.indexOf(tab);
    let next: number;
    switch (event.key) {
      case 'ArrowRight':
        next = (current + 1) % keys.length;
        break;
      case 'ArrowLeft':
        next = (current - 1 + keys.length) % keys.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = keys.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    setTab(keys[next]);
    event.currentTarget.querySelector<HTMLButtonElement>(`[data-tab="${keys[next]}"]`)?.focus();
  };

  const ratio = percent(task.completed, task.total);
  const sizeText =
    task.total > 0
      ? `${formatBytes(task.completed)} / ${formatBytes(task.total)}`
      : formatBytes(task.completed);
  const failed = task.status === 'error';

  const panel = (): ReactNode => {
    switch (tab) {
      case 'files':
        return <FilesPanel files={detail.files} archived={archived} />;
      case 'connections':
        return <ConnectionsPanel peers={detail.peers} servers={detail.servers} />;
      case 'trackers':
        return <TrackersPanel trackers={detail.status?.bittorrent?.announceList ?? []} />;
      default:
        return <InfoPanel task={task} status={detail.status} />;
    }
  };

  return (
    <Drawer title={task.name} onClose={onClose}>
      <div className="border-b border-line px-4 py-3">
        <StreamBar
          value={ratio}
          state={streamState(task)}
          label={t('task.progress', { name: task.name })}
        />
        <div className="mt-2 flex items-center gap-x-4 text-[13px] text-text-2 tabular-nums">
          <span className="text-text">{Math.floor(ratio * 100)}%</span>
          <span>{sizeText}</span>
          {task.status === 'active' && (
            <span className="ml-auto text-text">{formatSpeed(task.downloadSpeed)}</span>
          )}
        </div>
      </div>

      {failed && (
        <div role="alert" className="border-b border-line bg-bad-soft px-4 py-3">
          <p className="flex items-center gap-2 text-[14px] text-text">
            <CircleAlert className="h-4 w-4 shrink-0 text-bad" aria-hidden="true" />
            {t('detail.error.title')}
          </p>
          {task.errorMessage && (
            <p className="mt-1 text-[13px] break-words text-text">{task.errorMessage}</p>
          )}
          {detail.status?.errorCode && (
            <p className="mt-1 text-[12px] text-text-2 tabular-nums">
              {t('detail.error.code', { code: detail.status.errorCode })}
            </p>
          )}
        </div>
      )}

      <div
        role="tablist"
        aria-label={t('detail.title')}
        onKeyDown={onTabKeyDown}
        className="sticky top-0 z-10 flex border-b border-line bg-surface"
      >
        {TABS.map((item) => {
          const active = tab === item.key;
          return (
            <button
              key={item.key}
              type="button"
              role="tab"
              id={`${tabsId}-${item.key}`}
              data-tab={item.key}
              aria-selected={active}
              aria-controls={`${tabsId}-${item.key}-panel`}
              tabIndex={active ? 0 : -1}
              onClick={() => setTab(item.key)}
              className={`h-10 flex-1 border-b-2 text-[14px] transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus ${
                active
                  ? 'border-stream font-medium text-text'
                  : 'border-transparent text-text-2 hover:text-text'
              }`}
            >
              {t(item.label)}
            </button>
          );
        })}
      </div>

      <div
        role="tabpanel"
        id={`${tabsId}-${tab}-panel`}
        aria-labelledby={`${tabsId}-${tab}`}
        tabIndex={0}
        className="focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus"
      >
        {panel()}
      </div>
    </Drawer>
  );
}
