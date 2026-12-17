import { CircleAlert, FileUp, FolderOpen, X } from 'lucide-react';
import { useId, useMemo, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useI18n } from '../i18n';
import * as api from '../lib/api';
import { isFileName } from '../lib/aria2';
import { formatBytes } from '../lib/format';
import { isMagnet, parseLinks } from '../lib/links';
import { useEngine } from '../lib/store';
import { base64ToBytes, parseTorrent, type Torrent } from '../lib/torrent';
import Modal from './Modal';
import Button from './ui/Button';
import IconButton from './ui/IconButton';
import Input from './ui/Input';

const MAX_CONNECTIONS = 16;

interface PickedTorrent {
  /** 选中的文件名。 */
  name: string;
  dataBase64: string;
  torrent: Torrent;
}

interface Failure {
  /** 链接在输入框里的行号；种子文件没有行号。 */
  line: number | null;
  text: string;
  reason: string;
}

const FIELD =
  'w-full rounded-md border border-control bg-surface-2 px-3 text-[14px] text-text placeholder:text-text-3 focus:border-focus focus:outline-2 focus:outline-offset-1 focus:outline-focus';

/**
 * 新建任务：多行链接和种子文件。
 * 有无效的行时不提交，逐行指出行号；aria2 拒绝的链接（比如重复）留在输入框里，错误同时进提示条。
 */
export default function AddDialog({ onClose }: { onClose: () => void }) {
  const { settings, pushToast, actions } = useEngine();
  const { t } = useI18n();
  const formId = useId();

  const [text, setText] = useState('');
  const [picked, setPicked] = useState<PickedTorrent | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [torrentError, setTorrentError] = useState<string | null>(null);
  const [dir, setDir] = useState(settings.downloadDir);
  const [out, setOut] = useState('');
  const [connections, setConnections] = useState(String(settings.maxConnections));
  const [attempted, setAttempted] = useState(false);
  const [failures, setFailures] = useState<Failure[]>([]);
  const [submitting, setSubmitting] = useState(false);

  const parsed = useMemo(() => parseLinks(text), [text]);
  const nothingToAdd = parsed.links.length === 0 && picked === null;
  const singleLink =
    picked === null && parsed.links.length === 1 && !isMagnet(parsed.links[0].uri);
  const outName = out.trim();
  const outInvalid = singleLink && outName !== '' && !isFileName(outName);
  const allSelected = picked !== null && selected.size === picked.torrent.files.length;
  const selectedSize = picked
    ? picked.torrent.files.reduce(
        (sum, file) => (selected.has(file.index) ? sum + file.length : sum),
        0,
      )
    : 0;

  const problems: string[] = [];
  if (attempted) {
    if (nothingToAdd && parsed.rejected.length === 0) problems.push(t('add.empty'));
    for (const item of parsed.rejected) problems.push(t('add.invalid', { line: item.line }));
    if (picked && selected.size === 0) problems.push(t('add.torrent.none'));
    if (outInvalid) problems.push(t('add.out.invalid'));
  }
  for (const failure of failures) {
    problems.push(
      failure.line === null
        ? t('add.torrent.failed', { reason: failure.reason })
        : t('add.lineFailed', { line: failure.line, reason: failure.reason }),
    );
  }

  const pickTorrent = async (): Promise<void> => {
    try {
      const file = await api.pickTorrent();
      if (!file) return;
      const torrent = parseTorrent(base64ToBytes(file.dataBase64));
      setPicked({ name: file.name, dataBase64: file.dataBase64, torrent });
      setSelected(new Set(torrent.files.map((entry) => entry.index)));
      setTorrentError(null);
    } catch (error) {
      setPicked(null);
      setSelected(new Set());
      setTorrentError(api.toMessage(error));
    }
  };

  const pickDirectory = async (): Promise<void> => {
    try {
      const chosen = await api.pickDirectory();
      if (chosen) setDir(chosen);
    } catch (error) {
      pushToast('error', api.toMessage(error));
    }
  };

  const toggleFile = (index: number): void => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const toggleAll = (): void => {
    if (!picked) return;
    setSelected(
      allSelected ? new Set() : new Set(picked.torrent.files.map((file) => file.index)),
    );
  };

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (submitting) return;
    setAttempted(true);
    if (
      parsed.rejected.length > 0 ||
      nothingToAdd ||
      (picked && selected.size === 0) ||
      outInvalid
    ) {
      return;
    }

    // 输入框留空或不是数字时沿用设置里的连接数
    const typed = connections.trim() === '' ? Number.NaN : Number(connections);
    const perServer = Number.isFinite(typed)
      ? Math.min(MAX_CONNECTIONS, Math.max(1, Math.round(typed)))
      : settings.maxConnections;
    const options: Record<string, string> = { 'max-connection-per-server': String(perServer) };
    if (dir.trim()) options.dir = dir.trim();

    setSubmitting(true);
    const failed: Failure[] = [];
    let added = 0;
    try {
      for (const link of parsed.links) {
        try {
          const gid = await api.rpc<string>('addUri', [
            [link.uri],
            singleLink && outName ? { ...options, out: outName } : options,
          ]);
          // 记下原始链接：任务失败后 aria2 不再提供它，重试要靠这条
          actions.rememberLinks(gid, [link.uri], singleLink && outName ? outName : null);
          added += 1;
        } catch (error) {
          failed.push({ line: link.line, text: link.uri, reason: api.toMessage(error) });
        }
      }

      if (picked) {
        const torrentOptions = { ...options };
        if (!allSelected) {
          torrentOptions['select-file'] = [...selected].sort((a, b) => a - b).join(',');
        }
        try {
          await api.rpc('addTorrent', [picked.dataBase64, [], torrentOptions]);
          added += 1;
        } catch (error) {
          failed.push({ line: null, text: picked.name, reason: api.toMessage(error) });
        }
      }
    } finally {
      setSubmitting(false);
    }

    if (added > 0) {
      pushToast('info', t(added === 1 ? 'toast.added.one' : 'toast.added', { count: added }));
    }
    if (failed.length === 0) {
      onClose();
      return;
    }

    for (const failure of failed.slice(0, 3)) {
      pushToast(
        'error',
        failure.line === null
          ? t('add.torrent.failed', { reason: failure.reason })
          : t('add.lineFailed', { line: failure.line, reason: failure.reason }),
      );
    }

    // 没成功的链接留在输入框里，行号按剩下的内容重新排
    let line = 0;
    const rest = failed.map((failure) =>
      failure.line === null ? failure : { ...failure, line: (line += 1) },
    );
    setFailures(rest);
    setText(
      rest
        .filter((failure) => failure.line !== null)
        .map((failure) => failure.text)
        .join('\n'),
    );
  };

  return (
    <Modal
      title={t('add.title')}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form={formId} disabled={submitting}>
            {submitting ? t('add.submitting') : t('add.submit')}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        noValidate
        onSubmit={(event) => void submit(event)}
        onKeyDown={(event: KeyboardEvent<HTMLFormElement>) => {
          if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
            event.preventDefault();
            event.currentTarget.requestSubmit();
          }
        }}
        className="flex flex-col gap-4"
      >
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${formId}-links`} className="text-[14px] text-text">
            {t('add.links.label')}
          </label>
          <textarea
            id={`${formId}-links`}
            autoFocus
            data-autofocus
            rows={6}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setFailures([]);
            }}
            placeholder={t('add.links.placeholder')}
            aria-describedby={`${formId}-links-hint`}
            aria-invalid={attempted && parsed.rejected.length > 0}
            className={`${FIELD} py-2 leading-5`}
          />
          <p id={`${formId}-links-hint`} className="text-[13px] text-text-2">
            {t('add.links.hint')}
          </p>
        </div>

        {problems.length > 0 && (
          <div role="alert" className="rounded-md border border-line bg-bad-soft px-3 py-2">
            <ul className="flex flex-col gap-1 text-[13px] text-text">
              {problems.map((problem, index) => (
                <li key={index} className="flex items-start gap-2">
                  <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-bad" aria-hidden="true" />
                  <span className="min-w-0 break-words">{problem}</span>
                </li>
              ))}
            </ul>
            {attempted && parsed.rejected.length > 0 && (
              <p className="mt-1.5 text-[12px] text-text-2">{t('add.invalid.hint')}</p>
            )}
          </div>
        )}

        <div className="flex flex-col gap-2">
          <Button
            variant="ghost"
            icon={<FileUp className="h-4 w-4" aria-hidden="true" />}
            onClick={() => void pickTorrent()}
            className="self-start border border-line"
          >
            {t('add.torrent.pick')}
          </Button>

          {torrentError && (
            <p role="alert" className="flex items-start gap-2 text-[13px] text-text">
              <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-bad" aria-hidden="true" />
              <span className="min-w-0 break-words">
                {t('add.torrent.parseError', { reason: torrentError })}
              </span>
            </p>
          )}

          {picked && (
            <div className="overflow-hidden rounded-md border border-line">
              <div className="flex items-center gap-2 border-b border-line px-3 py-2">
                <p
                  className="min-w-0 flex-1 truncate text-[14px] text-text"
                  title={picked.torrent.name || picked.name}
                >
                  {picked.torrent.name || picked.name}
                </p>
                <Button variant="ghost" size="sm" onClick={toggleAll}>
                  {allSelected ? t('add.torrent.selectNone') : t('add.torrent.selectAll')}
                </Button>
                <IconButton
                  size="sm"
                  label={t('add.torrent.remove')}
                  onClick={() => {
                    setPicked(null);
                    setSelected(new Set());
                  }}
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </IconButton>
              </div>

              <ul aria-label={t('add.torrent.files')} className="max-h-48 overflow-y-auto">
                {picked.torrent.files.map((file) => (
                  <li
                    key={file.index}
                    className="flex items-center gap-2 border-b border-line px-3 py-1.5 last:border-b-0"
                  >
                    <input
                      type="checkbox"
                      id={`${formId}-file-${file.index}`}
                      checked={selected.has(file.index)}
                      onChange={() => toggleFile(file.index)}
                      className="h-4 w-4 shrink-0 accent-stream"
                    />
                    <label
                      htmlFor={`${formId}-file-${file.index}`}
                      className="min-w-0 flex-1 truncate text-[13px] text-text"
                      title={file.path}
                    >
                      {file.path}
                    </label>
                    <span className="shrink-0 text-[13px] text-text-2 tabular-nums">
                      {formatBytes(file.length)}
                    </span>
                  </li>
                ))}
              </ul>

              <p className="border-t border-line px-3 py-2 text-[12px] text-text-2 tabular-nums">
                {t('add.torrent.selected', {
                  count: selected.size,
                  total: picked.torrent.files.length,
                  size: formatBytes(selectedSize),
                })}
              </p>
            </div>
          )}
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${formId}-dir`} className="text-[14px] text-text">
            {t('add.dir.label')}
          </label>
          <Input
            id={`${formId}-dir`}
            value={dir}
            onChange={(event) => setDir(event.target.value)}
            trailing={
              <IconButton
                size="sm"
                label={t('add.dir.pick')}
                onClick={() => void pickDirectory()}
              >
                <FolderOpen className="h-4 w-4" aria-hidden="true" />
              </IconButton>
            }
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${formId}-connections`} className="text-[14px] text-text">
            {t('add.connections.label')}
          </label>
          <div className="flex items-center gap-3 max-[719px]:flex-col max-[719px]:items-start">
            <Input
              id={`${formId}-connections`}
              type="number"
              min={1}
              max={MAX_CONNECTIONS}
              value={connections}
              onChange={(event) => setConnections(event.target.value)}
              aria-describedby={`${formId}-connections-hint`}
              className="w-28 max-[719px]:w-full"
            />
            <p id={`${formId}-connections-hint`} className="text-[13px] text-text-2">
              {t('add.connections.hint')}
            </p>
          </div>
        </div>

        {singleLink && (
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${formId}-out`} className="text-[14px] text-text">
              {t('add.out.label')}
            </label>
            <Input
              id={`${formId}-out`}
              value={out}
              onChange={(event) => setOut(event.target.value)}
              placeholder={t('add.out.hint')}
              aria-invalid={outInvalid}
              aria-describedby={`${formId}-out-hint`}
            />
            <p id={`${formId}-out-hint`} className="text-[13px] text-text-2">
              {t('add.out.hint')}
            </p>
          </div>
        )}
      </form>
    </Modal>
  );
}
