import { Languages, Monitor, Moon, Plus, Search, Sun, X } from 'lucide-react';
import { useI18n } from '../i18n';
import type { SortKey } from '../lib/aria2';
import { useEngine } from '../lib/store';
import type { Settings, ViewKey } from '../lib/types';
import SortMenu from './SortMenu';
import Button from './ui/Button';
import IconButton from './ui/IconButton';
import Input from './ui/Input';

const NEXT_THEME: Record<Settings['theme'], Settings['theme']> = {
  dark: 'light',
  light: 'system',
  system: 'dark',
};

const THEME_ICON = { dark: Moon, light: Sun, system: Monitor };

interface TopbarProps {
  view: ViewKey;
  count: number;
  query: string;
  onQuery: (value: string) => void;
  onNewTask: () => void;
  /** 引擎还没连上时不能新建任务：提交了也没有 aria2 接收。 */
  newTaskDisabled?: boolean;
  /** 列表的排序方式和修改回调；设置页没有列表，不传。 */
  sort?: SortKey;
  onSort?: (value: SortKey) => void;
}

/** 顶栏：视图标题、搜索框、排序、主题、语言、“新建任务”主按钮。 */
export default function Topbar({
  view,
  count,
  query,
  onQuery,
  onNewTask,
  newTaskDisabled,
  sort,
  onSort,
}: TopbarProps) {
  const { settings, actions } = useEngine();
  const { t, language } = useI18n();

  const ThemeIcon = THEME_ICON[settings.theme];
  const title =
    view === 'settings' ? t('nav.settings') : t('topbar.viewTitle', { name: t(`nav.${view}`), count });
  const nextLanguage = language === 'zh' ? 'en' : 'zh';

  return (
    <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line px-4">
      <h1 className="min-w-0 flex-1 truncate text-[20px] font-semibold text-text">{title}</h1>

      <Input
        type="text"
        value={query}
        onChange={(event) => onQuery(event.target.value)}
        placeholder={t('topbar.search')}
        aria-label={t('topbar.search')}
        leading={<Search className="h-4 w-4" aria-hidden="true" />}
        trailing={
          query ? (
            <IconButton size="sm" label={t('topbar.searchClear')} onClick={() => onQuery('')}>
              <X className="h-4 w-4" aria-hidden="true" />
            </IconButton>
          ) : undefined
        }
        className="w-64 max-[719px]:w-40"
      />

      {sort && onSort && <SortMenu value={sort} onChange={onSort} />}

      {/* 主题和语言随手就切，保存时不弹提示；窗口窄时只留图标。
          读屏软件念的是“主题：深色”这样的名字，不只是“主题”。 */}
      <Button
        variant="ghost"
        size="sm"
        aria-label={t('topbar.theme.current', { value: t(`topbar.theme.${settings.theme}`) })}
        title={t('topbar.theme.current', { value: t(`topbar.theme.${settings.theme}`) })}
        icon={<ThemeIcon className="h-4 w-4" aria-hidden="true" />}
        onClick={() => void actions.saveSettings({ theme: NEXT_THEME[settings.theme] }, true)}
      >
        <span className="max-[1040px]:hidden">{t(`topbar.theme.${settings.theme}`)}</span>
      </Button>

      <Button
        variant="ghost"
        size="sm"
        aria-label={t('topbar.language.current', { value: t(`topbar.language.${language}`) })}
        title={t('topbar.language.current', { value: t(`topbar.language.${language}`) })}
        icon={<Languages className="h-4 w-4" aria-hidden="true" />}
        onClick={() => void actions.saveSettings({ language: nextLanguage }, true)}
      >
        <span className="max-[1040px]:hidden">{t(`topbar.language.${language}`)}</span>
      </Button>

      <Button
        icon={<Plus className="h-4 w-4" aria-hidden="true" />}
        onClick={onNewTask}
        disabled={newTaskDisabled}
        className="max-[719px]:px-2.5"
      >
        {t('topbar.newTask')}
      </Button>
    </header>
  );
}
