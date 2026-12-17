import { getVersion } from '@tauri-apps/api/app';
import {
  ArrowDown,
  ArrowUp,
  CircleAlert,
  CircleCheck,
  Clock,
  Download,
  Settings as SettingsIcon,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useI18n } from '../i18n';
import { formatSpeed } from '../lib/format';
import { useEngine } from '../lib/store';
import type { TaskViews, ViewKey } from '../lib/types';
import Logo from './Logo';
import TideChart from './TideChart';

interface NavItem {
  key: ViewKey;
  icon: LucideIcon;
  count?: keyof TaskViews;
}

const NAV: NavItem[] = [
  { key: 'downloading', icon: Download, count: 'downloading' },
  { key: 'waiting', icon: Clock, count: 'waiting' },
  { key: 'completed', icon: CircleCheck, count: 'completed' },
  { key: 'failed', icon: CircleAlert, count: 'failed' },
  { key: 'settings', icon: SettingsIcon },
];

interface SidebarProps {
  view: ViewKey;
  onSelect: (view: ViewKey) => void;
}

/** 左栏：品牌标记、五个导航项、底部潮汐图和全局速度。窗口小于 900px 时收成图标栏。 */
export default function Sidebar({ view, onSelect }: SidebarProps) {
  const { tasks, speedHistory } = useEngine();
  const { t } = useI18n();
  const [version, setVersion] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getVersion()
      .then((value) => {
        if (!cancelled) setVersion(value);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const latest = speedHistory[speedHistory.length - 1] ?? { down: 0, up: 0 };
  const compact = [
    { icon: ArrowDown, color: 'text-stream', speed: latest.down },
    { icon: ArrowUp, color: 'text-upload', speed: latest.up },
  ];

  return (
    <aside className="flex w-52 shrink-0 flex-col border-r border-line bg-rail max-[899px]:w-16">
      <div className="flex h-14 items-center gap-2.5 px-4 max-[899px]:justify-center max-[899px]:px-0">
        <Logo size={28} />
        <span className="text-[16px] font-semibold text-text max-[899px]:hidden">AriaFlow</span>
      </div>

      <nav aria-label={t('nav.label')} className="flex flex-1 flex-col gap-1 px-2">
        {NAV.map((item) => {
          const active = view === item.key;
          const count = item.count ? tasks[item.count].length : null;
          return (
            <button
              key={item.key}
              type="button"
              aria-current={active ? 'page' : undefined}
              title={t(`nav.${item.key}`)}
              onClick={() => onSelect(item.key)}
              className={`flex h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-[14px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus max-[899px]:justify-center max-[899px]:px-0 ${
                active ? 'bg-surface-2 font-medium text-text' : 'text-text-2 hover:bg-surface-2 hover:text-text'
              }`}
            >
              <item.icon
                className={`h-4 w-4 shrink-0 ${active ? 'text-stream' : ''}`}
                aria-hidden="true"
              />
              <span className="flex-1 text-left max-[899px]:hidden">{t(`nav.${item.key}`)}</span>
              {count !== null && (
                <span className="text-[12px] text-text-2 tabular-nums max-[899px]:hidden">
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="px-4 pb-4 max-[899px]:hidden">
        <TideChart data={speedHistory} />
        {version && (
          <p className="mt-2 text-[12px] text-text-2 tabular-nums">
            {t('app.version', { version })}
          </p>
        )}
      </div>

      <div
        aria-label={t('chart.global')}
        className="hidden flex-col gap-1 px-2 pb-3 text-[12px] text-text-2 tabular-nums max-[899px]:flex"
      >
        {compact.map(({ icon: Icon, color, speed }) => (
          <div key={color} className="flex items-center justify-center gap-1" title={formatSpeed(speed)}>
            <Icon className={`h-3 w-3 shrink-0 ${color}`} aria-hidden="true" />
            <span className="truncate">{formatSpeed(speed).split(' ')[0]}</span>
          </div>
        ))}
      </div>
    </aside>
  );
}
