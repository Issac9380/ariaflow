import {
  CircleAlert,
  CircleCheck,
  Clock,
  Download,
  LoaderCircle,
  Plus,
  Search,
} from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import AddDialog from './components/AddDialog';
import EmptyState from './components/EmptyState';
import EngineOffline from './components/EngineOffline';
import SettingsView from './components/SettingsView';
import Sidebar from './components/Sidebar';
import TaskDetail from './components/TaskDetail';
import TaskRow from './components/TaskRow';
import Toast from './components/Toast';
import Topbar from './components/Topbar';
import Button from './components/ui/Button';
import { I18nProvider, useI18n } from './i18n';
import { sortTasks, type SortKey } from './lib/aria2';
import { RECORD_LIMIT } from './lib/records';
import { EngineProvider, useEngine } from './lib/store';
import { ThemeProvider } from './lib/theme';
import type { Task, ViewKey } from './lib/types';

const LIST_ICONS = {
  downloading: Download,
  waiting: Clock,
  completed: CircleCheck,
  failed: CircleAlert,
};

const NO_TASKS: Task[] = [];

export default function App() {
  return (
    <EngineProvider>
      <AppFrame />
    </EngineProvider>
  );
}

/** 主题和语言都取自设置，所以放在仓库里面。 */
function AppFrame() {
  const { settings } = useEngine();

  return (
    <ThemeProvider theme={settings.theme}>
      <I18nProvider language={settings.language}>
        <Workspace />
      </I18nProvider>
    </ThemeProvider>
  );
}

function Workspace() {
  const { snapshot, tasks, actions } = useEngine();
  const { t, language } = useI18n();
  const [view, setView] = useState<ViewKey>('downloading');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortKey>('default');
  const [adding, setAdding] = useState(false);
  const [detailGid, setDetailGid] = useState<string | null>(null);

  const handleNewTask = (): void => setAdding(true);

  const list = view === 'settings' ? NO_TASKS : tasks[view];
  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    const matched = keyword
      ? list.filter((task) => task.name.toLowerCase().includes(keyword))
      : list;
    return sortTasks(matched, sort, language);
  }, [list, query, sort, language]);

  const finishedCount = tasks.completed.length + tasks.failed.length;

  // 任务被删除后详情面板跟着关掉
  const detailTask = useMemo(() => {
    if (detailGid === null) return null;
    const all = [...tasks.downloading, ...tasks.waiting, ...tasks.completed, ...tasks.failed];
    return all.find((task) => task.gid === detailGid) ?? null;
  }, [detailGid, tasks]);

  const body = (): ReactNode => {
    if (view === 'settings') {
      return <SettingsView />;
    }

    if (!snapshot || snapshot.starting) {
      return (
        <EmptyState
          icon={<LoaderCircle className="h-8 w-8 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
          title={t('list.connecting')}
        />
      );
    }

    if (!snapshot.connected) {
      return (
        <EngineOffline
          reason={snapshot.error}
          onRetry={actions.restartEngine}
        />
      );
    }

    if (filtered.length === 0) {
      if (query.trim()) {
        return (
          <EmptyState
            icon={<Search className="h-8 w-8" aria-hidden="true" />}
            title={t('empty.search.title')}
            hint={t('empty.search.hint')}
          />
        );
      }
      const Icon = LIST_ICONS[view];
      return (
        <EmptyState
          icon={<Icon className="h-8 w-8" aria-hidden="true" />}
          title={t(`empty.${view}.title`)}
          hint={t(`empty.${view}.hint`)}
          action={
            view === 'downloading' ? (
              <Button
                icon={<Plus className="h-4 w-4" aria-hidden="true" />}
                onClick={handleNewTask}
              >
                {t('empty.action')}
              </Button>
            ) : undefined
          }
        />
      );
    }

    return (
      <>
        {(view === 'completed' || view === 'failed') && finishedCount >= RECORD_LIMIT && (
          <p className="shrink-0 border-b border-line px-4 py-2 text-[12px] text-text-3">
            {t('list.recordLimit')}
          </p>
        )}
        <ul
          aria-label={t(`nav.${view}`)}
          // 行里的按钮消失时焦点回到这里（见 TaskRow）
          tabIndex={-1}
          className="min-h-0 flex-1 overflow-y-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus"
        >
          {filtered.map((task) => (
            <TaskRow key={task.gid} task={task} onDetail={(item) => setDetailGid(item.gid)} />
          ))}
        </ul>
      </>
    );
  };

  return (
    <div className="flex h-screen overflow-hidden bg-bg text-text">
      <Sidebar view={view} onSelect={setView} />
      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar
          view={view}
          count={list.length}
          query={query}
          onQuery={setQuery}
          onNewTask={handleNewTask}
          newTaskDisabled={!snapshot || snapshot.starting}
          sort={view === 'settings' ? undefined : sort}
          onSort={view === 'settings' ? undefined : setSort}
        />
        <main className="flex min-h-0 flex-1 flex-col bg-surface">{body()}</main>
      </div>

      {adding && <AddDialog onClose={() => setAdding(false)} />}
      {detailTask && snapshot?.connected && (
        <TaskDetail task={detailTask} onClose={() => setDetailGid(null)} />
      )}
      <Toast />
    </div>
  );
}
