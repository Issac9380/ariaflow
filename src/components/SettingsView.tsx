import { getVersion } from '@tauri-apps/api/app';
import { CircleAlert, FolderOpen } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useI18n } from '../i18n';
import * as api from '../lib/api';
import { formatBytes } from '../lib/format';
import { useEngine } from '../lib/store';
import type { Settings } from '../lib/types';
import { useUpdate } from '../lib/update';
import StreamBar from './StreamBar';
import Button from './ui/Button';
import IconButton from './ui/IconButton';
import Input from './ui/Input';

const MAX_CONCURRENT = 100;
const MAX_CONNECTIONS = 16;
/** 限速上限：10 GB/s，够用又不会在换算成字节时丢精度。 */
const MAX_LIMIT_KB = 10_000_000;

function kb(bytes: number): string {
  return String(Math.round(bytes / 1000));
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-b border-line py-5 last:border-b-0">
      <h2 className="text-[16px] font-medium text-text">{title}</h2>
      <div className="mt-1">{children}</div>
    </section>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-4 py-3 max-[719px]:flex-col max-[719px]:items-start">
      <div className="min-w-0 flex-1">
        <p className="text-[14px] text-text">{label}</p>
        {hint && <p className="mt-0.5 text-[13px] text-text-2">{hint}</p>}
      </div>
      <div className="w-72 shrink-0 max-[719px]:w-full">{children}</div>
    </div>
  );
}

interface Option<T extends string> {
  value: T;
  label: string;
}

/**
 * 分段单选：只有选中的那一项在 Tab 顺序里，方向键切换并选中（单选组的惯例），
 * Home、End 跳到首尾。
 */
function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: Option<T>[];
  onChange: (value: T) => void;
}) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const current = options.findIndex((option) => option.value === value);
    let next: number;
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        next = (current + 1) % options.length;
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        next = (current - 1 + options.length) % options.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = options.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    if (options[next].value !== value) onChange(options[next].value);
    buttons.current[next]?.focus();
  };

  return (
    <div
      role="radiogroup"
      aria-label={label}
      onKeyDown={onKeyDown}
      className="flex rounded-md border border-line bg-surface-2 p-0.5"
    >
      {options.map((option, index) => {
        const checked = option.value === value;
        return (
          <button
            key={option.value}
            ref={(element) => {
              buttons.current[index] = element;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            onClick={() => onChange(option.value)}
            className={`h-7 flex-1 rounded-xs px-2 text-[13px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus ${
              checked ? 'bg-stream-soft font-medium text-text' : 'text-text-2 hover:text-text'
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * 设置页。开关和分段按钮改了立即保存；输入框在失焦或回车时保存，
 * 这样每敲一个键不会写一次文件。
 */
export default function SettingsView() {
  const { settings, engineInfo, actions, pushToast } = useEngine();
  const { t } = useI18n();
  const updater = useUpdate();

  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [dir, setDir] = useState(settings.downloadDir);
  const [maxConcurrent, setMaxConcurrent] = useState(String(settings.maxConcurrent));
  const [maxConnections, setMaxConnections] = useState(String(settings.maxConnections));
  const [downloadLimit, setDownloadLimit] = useState(kb(settings.maxOverallDownloadLimit));
  const [uploadLimit, setUploadLimit] = useState(kb(settings.maxOverallUploadLimit));

  useEffect(() => {
    let cancelled = false;
    getVersion()
      .then((version) => {
        if (!cancelled) setAppVersion(version);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // 设置在别处改了（比如顶栏切主题）之后，对应的输入框回到保存的值。
  // 只动真的变了的那一项：别的输入框里没提交的内容不会被冲掉。
  const saved = useRef(settings);
  useEffect(() => {
    const before = saved.current;
    saved.current = settings;
    if (before.downloadDir !== settings.downloadDir) setDir(settings.downloadDir);
    if (before.maxConcurrent !== settings.maxConcurrent) {
      setMaxConcurrent(String(settings.maxConcurrent));
    }
    if (before.maxConnections !== settings.maxConnections) {
      setMaxConnections(String(settings.maxConnections));
    }
    if (before.maxOverallDownloadLimit !== settings.maxOverallDownloadLimit) {
      setDownloadLimit(kb(settings.maxOverallDownloadLimit));
    }
    if (before.maxOverallUploadLimit !== settings.maxOverallUploadLimit) {
      setUploadLimit(kb(settings.maxOverallUploadLimit));
    }
  }, [settings]);

  const save = (patch: Partial<Settings>): void => {
    void actions.saveSettings(patch);
  };

  const pickDirectory = async (): Promise<void> => {
    try {
      const chosen = await api.pickDirectory();
      if (chosen && chosen !== settings.downloadDir) {
        setDir(chosen);
        save({ downloadDir: chosen });
      }
    } catch (error) {
      pushToast('error', api.toMessage(error));
    }
  };

  const commitDir = (): void => {
    const value = dir.trim();
    // 目录为空时“打开文件”和“在文件夹中显示”都会失去可打开的范围，所以不让保存
    if (value === '') {
      pushToast('error', t('settings.invalidDir'));
      setDir(settings.downloadDir);
      return;
    }
    if (value !== settings.downloadDir) save({ downloadDir: value });
  };

  const parseWhole = (raw: string, min: number, max: number): number | null => {
    const value = Number(raw);
    if (raw.trim() === '' || !Number.isInteger(value) || value < min || value > max) {
      pushToast('error', t('settings.invalidNumber', { min, max }));
      return null;
    }
    return value;
  };

  const commitMaxConcurrent = (): void => {
    const value = parseWhole(maxConcurrent, 1, MAX_CONCURRENT);
    if (value === null) setMaxConcurrent(String(settings.maxConcurrent));
    else if (value !== settings.maxConcurrent) save({ maxConcurrent: value });
  };

  const commitMaxConnections = (): void => {
    const value = parseWhole(maxConnections, 1, MAX_CONNECTIONS);
    if (value === null) setMaxConnections(String(settings.maxConnections));
    else if (value !== settings.maxConnections) save({ maxConnections: value });
  };

  const commitLimit = (
    field: 'maxOverallDownloadLimit' | 'maxOverallUploadLimit',
    raw: string,
    reset: (value: string) => void,
  ): void => {
    const value = parseWhole(raw, 0, MAX_LIMIT_KB);
    if (value === null) {
      reset(kb(settings[field]));
      return;
    }
    const bytes = value * 1000;
    if (bytes !== settings[field]) save({ [field]: bytes });
  };

  const onEnter = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter') event.currentTarget.blur();
  };

  const { state } = updater;
  const busy = state.status === 'checking' || state.status === 'downloading';
  const percentText =
    state.total && state.total > 0
      ? Math.min(100, Math.floor((state.downloaded / state.total) * 100))
      : 0;

  const updateMessage = (): string => {
    switch (state.status) {
      case 'checking':
        return t('update.checking');
      case 'upToDate':
        return t('update.upToDate');
      case 'available':
        return t('update.available', { version: state.version ?? '' });
      case 'downloading':
        // 更新源没给安装包大小时没有百分比可显示
        return state.total
          ? t('update.downloading', { percent: percentText })
          : t('update.downloading.unknown');
      case 'installing':
        return t('update.installing');
      case 'error':
        return t('update.error', { reason: state.error ?? '' });
      default:
        return '';
    }
  };

  const themeOptions: Option<Settings['theme']>[] = [
    { value: 'system', label: t('topbar.theme.system') },
    { value: 'dark', label: t('topbar.theme.dark') },
    { value: 'light', label: t('topbar.theme.light') },
  ];
  const languageOptions: Option<Settings['language']>[] = [
    { value: 'auto', label: t('settings.language.auto') },
    { value: 'zh', label: t('topbar.language.zh') },
    { value: 'en', label: t('topbar.language.en') },
  ];

  const about: [string, string][] = [
    [t('about.version'), appVersion ?? t('engine.offline.unknown')],
    [t('about.aria2'), engineInfo?.version || t('engine.offline.unknown')],
    [t('about.author'), t('about.author.name')],
    [t('about.license'), t('about.license.value')],
  ];

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-3xl px-6">
        <Section title={t('settings.section.downloads')}>
          <Row label={t('settings.downloadDir')} hint={t('settings.downloadDir.hint')}>
            <Input
              value={dir}
              aria-label={t('settings.downloadDir')}
              onChange={(event) => setDir(event.target.value)}
              onBlur={commitDir}
              onKeyDown={onEnter}
              trailing={
                <IconButton
                  size="sm"
                  label={t('settings.downloadDir.pick')}
                  onClick={() => void pickDirectory()}
                >
                  <FolderOpen className="h-4 w-4" aria-hidden="true" />
                </IconButton>
              }
            />
          </Row>
          <Row label={t('settings.maxConcurrent')} hint={t('settings.maxConcurrent.hint')}>
            <Input
              type="number"
              min={1}
              max={MAX_CONCURRENT}
              value={maxConcurrent}
              aria-label={t('settings.maxConcurrent')}
              onChange={(event) => setMaxConcurrent(event.target.value)}
              onBlur={commitMaxConcurrent}
              onKeyDown={onEnter}
              className="w-28"
            />
          </Row>
          <Row label={t('settings.maxConnections')} hint={t('settings.maxConnections.hint')}>
            <Input
              type="number"
              min={1}
              max={MAX_CONNECTIONS}
              value={maxConnections}
              aria-label={t('settings.maxConnections')}
              onChange={(event) => setMaxConnections(event.target.value)}
              onBlur={commitMaxConnections}
              onKeyDown={onEnter}
              className="w-28"
            />
          </Row>
        </Section>

        <Section title={t('settings.section.speed')}>
          <Row label={t('settings.downloadLimit')} hint={t('settings.limit.hint')}>
            <Input
              type="number"
              min={0}
              max={MAX_LIMIT_KB}
              value={downloadLimit}
              aria-label={t('settings.downloadLimit')}
              onChange={(event) => setDownloadLimit(event.target.value)}
              onBlur={() =>
                commitLimit('maxOverallDownloadLimit', downloadLimit, setDownloadLimit)
              }
              onKeyDown={onEnter}
              className="w-40"
              trailing={
                <span className="text-[12px] text-text-3">{t('settings.limit.unit')}</span>
              }
            />
          </Row>
          <Row label={t('settings.uploadLimit')} hint={t('settings.limit.hint')}>
            <Input
              type="number"
              min={0}
              max={MAX_LIMIT_KB}
              value={uploadLimit}
              aria-label={t('settings.uploadLimit')}
              onChange={(event) => setUploadLimit(event.target.value)}
              onBlur={() => commitLimit('maxOverallUploadLimit', uploadLimit, setUploadLimit)}
              onKeyDown={onEnter}
              className="w-40"
              trailing={
                <span className="text-[12px] text-text-3">{t('settings.limit.unit')}</span>
              }
            />
          </Row>
        </Section>

        <Section title={t('settings.section.appearance')}>
          <Row label={t('settings.theme')}>
            <Segmented
              label={t('settings.theme')}
              value={settings.theme}
              options={themeOptions}
              onChange={(theme) => {
                if (theme !== settings.theme) save({ theme });
              }}
            />
          </Row>
          <Row label={t('settings.language')}>
            <Segmented
              label={t('settings.language')}
              value={settings.language}
              options={languageOptions}
              onChange={(language) => {
                if (language !== settings.language) save({ language });
              }}
            />
          </Row>
        </Section>

        <Section title={t('settings.section.general')}>
          <Row
            label={t('settings.minimizeToTray')}
            hint={t('settings.minimizeToTray.hint')}
          >
            <button
              type="button"
              role="switch"
              aria-checked={settings.minimizeToTray}
              aria-label={t('settings.minimizeToTray')}
              onClick={() => save({ minimizeToTray: !settings.minimizeToTray })}
              className={`relative h-5 w-9 shrink-0 rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus ${
                settings.minimizeToTray ? 'bg-stream-strong' : 'bg-control'
              }`}
            >
              <span
                className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-surface transition-transform motion-reduce:transition-none ${
                  settings.minimizeToTray ? 'translate-x-4' : ''
                }`}
              />
            </button>
          </Row>
        </Section>

        <Section title={t('settings.section.update')}>
          <div className="flex flex-col gap-2 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="ghost"
                className="border border-line"
                disabled={busy || state.status === 'installing'}
                onClick={() => void updater.check()}
              >
                {t('update.check')}
              </Button>
              {(state.status === 'available' ||
                (state.status === 'error' && state.version !== null)) && (
                <Button onClick={() => void updater.install()}>{t('update.install')}</Button>
              )}
            </div>

            {state.status === 'downloading' && (
              <>
                <StreamBar
                  value={state.total ? state.downloaded / state.total : 0}
                  state="downloading"
                  label={t('update.install')}
                />
                <p className="text-[12px] text-text-3 tabular-nums">
                  {formatBytes(state.downloaded)}
                  {state.total ? ` / ${formatBytes(state.total)}` : ''}
                </p>
              </>
            )}

            {/* 播报区域一直在，内容出现时读屏软件才念得出来 */}
            <p
              aria-live="polite"
              className="flex items-start gap-2 text-[13px] break-words text-text-2"
            >
              {state.status === 'error' && (
                <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-bad" aria-hidden="true" />
              )}
              <span className="min-w-0">{updateMessage()}</span>
            </p>

            {state.status === 'available' && state.notes && (
              <div>
                <p className="text-[12px] text-text-3">{t('update.notes')}</p>
                <p className="mt-1 max-h-40 overflow-y-auto text-[13px] whitespace-pre-wrap text-text-2">
                  {state.notes}
                </p>
              </div>
            )}
          </div>
        </Section>

        <Section title={t('settings.section.about')}>
          <dl className="py-1">
            {about.map(([label, value]) => (
              <div
                key={label}
                className="grid grid-cols-[8rem_1fr] gap-3 border-b border-line py-2 last:border-b-0"
              >
                <dt className="text-[13px] text-text-2">{label}</dt>
                <dd className="min-w-0 text-[13px] break-words text-text tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
        </Section>
      </div>
    </div>
  );
}
