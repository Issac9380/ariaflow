import {
  ArrowDown,
  ArrowUp,
  CircleAlert,
  CircleCheck,
  CirclePause,
  Clock,
  ExternalLink,
  FolderOpen,
  Info,
  Pause,
  Play,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useLayoutEffect, useRef } from 'react';
import { useI18n, type Translate } from '../i18n';
import { taskPath } from '../lib/aria2';
import { formatBytes, formatDuration, formatSpeed, percent } from '../lib/format';
import { useEngine } from '../lib/store';
import type { Task } from '../lib/types';
import StreamBar, { streamState } from './StreamBar';
import IconButton from './ui/IconButton';

const ICON = 'h-4 w-4';
const STATUS_ICON = 'h-3.5 w-3.5 shrink-0';

interface TaskRowProps {
  task: Task;
  /** 传入时显示“详情”按钮。 */
  onDetail?: (task: Task) => void;
}

/** 右上角：下载中显示速度，其余显示状态。颜色只在图标上。 */
function status(task: Task, t: Translate): ReactNode {
  switch (task.status) {
    case 'active':
      return (
        <>
          <ArrowDown className={`${STATUS_ICON} text-stream`} aria-hidden="true" />
          {formatSpeed(task.downloadSpeed)}
        </>
      );
    case 'complete':
      return task.seeding ? (
        <>
          <ArrowUp className={`${STATUS_ICON} text-upload`} aria-hidden="true" />
          {formatSpeed(task.uploadSpeed)}
        </>
      ) : (
        <>
          <CircleCheck className={`${STATUS_ICON} text-good`} aria-hidden="true" />
          {t('task.status.completed')}
        </>
      );
    case 'error':
      return (
        <>
          <CircleAlert className={`${STATUS_ICON} text-bad`} aria-hidden="true" />
          {t('task.status.failed')}
        </>
      );
    case 'paused':
      return (
        <>
          <CirclePause className={`${STATUS_ICON} text-text-3`} aria-hidden="true" />
          {t('task.status.paused')}
        </>
      );
    default:
      return (
        <>
          <Clock className={`${STATUS_ICON} text-text-3`} aria-hidden="true" />
          {t('task.status.waiting')}
        </>
      );
  }
}

export default function TaskRow({ task, onDetail }: TaskRowProps) {
  const { actions } = useEngine();
  const { t, language } = useI18n();
  const row = useRef<HTMLLIElement>(null);
  const hadFocus = useRef(false);

  // 焦点所在的按钮消失时（暂停后换成“继续”、任务被删后整行消失），把焦点交还给列表，
  // 否则焦点会掉到页面上，键盘用户得从头 Tab 一遍。
  useLayoutEffect(() => {
    if (hadFocus.current && row.current && !row.current.contains(document.activeElement)) {
      row.current.closest('ul')?.focus();
    }
  });
  useLayoutEffect(() => {
    const element = row.current;
    return () => {
      if (hadFocus.current && element?.contains(document.activeElement)) {
        element.closest('ul')?.focus();
      }
    };
  }, []);

  const ratio = percent(task.completed, task.total);
  const percentText = `${Math.floor(ratio * 100)}%`;
  const sizeText =
    task.total > 0
      ? `${formatBytes(task.completed)} / ${formatBytes(task.total)}`
      : formatBytes(task.completed);

  const remaining = task.total - task.completed;
  const eta =
    task.status === 'active' && task.downloadSpeed > 0 && remaining > 0
      ? remaining / task.downloadSpeed
      : 0;
  const etaText = task.status === 'active' ? t('task.eta', { time: formatDuration(eta, language) }) : '';

  const peers =
    task.status === 'active' ? t('task.connections', { count: task.connections }) : '';
  const seeders =
    task.status === 'active' && task.seeders !== null
      ? t('task.seeders', { count: task.seeders })
      : '';
  const peersText = seeders ? `${peers} / ${seeders}` : peers;

  const finished = task.status === 'complete' || task.status === 'error';
  const buttons: ReactNode[] = [];

  if (task.status === 'active') {
    buttons.push(
      <IconButton
        key="pause"
        size="sm"
        label={t('task.pause')}
        onClick={() => void actions.pause(task.gid)}
      >
        <Pause className={ICON} aria-hidden="true" />
      </IconButton>,
    );
  }
  // 只有暂停的任务能继续：排队中（waiting）的任务 unpause 会被 aria2 拒绝
  if (task.status === 'paused') {
    buttons.push(
      <IconButton
        key="resume"
        size="sm"
        label={t('task.resume')}
        onClick={() => void actions.resume(task.gid)}
      >
        <Play className={ICON} aria-hidden="true" />
      </IconButton>,
    );
  }
  if (task.status === 'complete') {
    buttons.push(
      <IconButton
        key="open"
        size="sm"
        label={t('task.open')}
        onClick={() => void actions.openPath(taskPath(task), false)}
      >
        <ExternalLink className={ICON} aria-hidden="true" />
      </IconButton>,
      <IconButton
        key="reveal"
        size="sm"
        label={t('task.reveal')}
        onClick={() => void actions.openPath(taskPath(task), true)}
      >
        <FolderOpen className={ICON} aria-hidden="true" />
      </IconButton>,
    );
  }
  if (task.status === 'error' && !task.hasMetadata) {
    buttons.push(
      <IconButton
        key="retry"
        size="sm"
        label={t('task.retry')}
        onClick={() => void actions.retry(task.gid)}
      >
        <RotateCcw className={ICON} aria-hidden="true" />
      </IconButton>,
    );
  }
  if (onDetail) {
    buttons.push(
      <IconButton key="detail" size="sm" label={t('task.details')} onClick={() => onDetail(task)}>
        <Info className={ICON} aria-hidden="true" />
      </IconButton>,
    );
  }
  buttons.push(
    <IconButton
      key="remove"
      size="sm"
      label={finished ? t('task.removeRecord') : t('task.remove')}
      onClick={() => void (finished ? actions.removeRecord(task.gid) : actions.remove(task.gid))}
    >
      <Trash2 className={ICON} aria-hidden="true" />
    </IconButton>,
  );

  return (
    <li
      ref={row}
      onFocus={() => {
        hadFocus.current = true;
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) hadFocus.current = false;
      }}
      className="group flex flex-col gap-2 border-b border-line px-4 py-3 transition-colors hover:bg-surface-2"
    >
      <div className="flex items-center gap-3">
        <p className="min-w-0 flex-1 truncate text-[16px] text-text" title={task.name}>
          {task.name}
        </p>
        <div className="flex shrink-0 items-center gap-1.5 text-[13px] text-text-2 tabular-nums">
          {status(task, t)}
        </div>
        <div className="flex w-32 shrink-0 justify-end gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100">
          {buttons}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
        <div className="min-w-[8rem] flex-1 max-[719px]:basis-full">
          <StreamBar
            value={ratio}
            state={streamState(task)}
            label={t('task.progress', { name: task.name })}
          />
        </div>
        <div className="flex shrink-0 items-center gap-x-4 text-[13px] text-text-2 tabular-nums max-[719px]:w-full max-[719px]:justify-between">
          <span className="w-11 text-right text-text max-[719px]:w-auto max-[719px]:text-left">
            {percentText}
          </span>
          <span className="w-44 text-right max-[719px]:w-auto">{sizeText}</span>
          {task.status === 'error' ? (
            <span
              className="w-68 min-w-0 truncate text-left max-[719px]:w-full max-[719px]:basis-full"
              title={task.errorMessage ?? undefined}
            >
              {task.errorMessage}
            </span>
          ) : (
            <>
              <span
                className="w-36 truncate text-right max-[719px]:hidden"
                title={peersText || undefined}
              >
                {peersText}
              </span>
              <span className="w-28 truncate text-right max-[719px]:w-auto">{etaText}</span>
            </>
          )}
        </div>
      </div>
    </li>
  );
}
