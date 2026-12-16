import { X } from 'lucide-react';
import { useEffect, useId, useRef, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../i18n';
import IconButton from './ui/IconButton';

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

/**
 * 焦点在面板里时归这个面板；落在 body 上（点了面板里的非可聚焦区域，或刚聚焦的元素被移除）
 * 时归最上层的对话框。焦点在别的对话框里时谁都不响应。
 */
function ownsFocus(element: HTMLElement): boolean {
  const active = document.activeElement;
  if (active && element.contains(active)) return true;
  if (active && active !== document.body) return false;
  const dialogs = document.querySelectorAll('[role="dialog"]');
  return dialogs[dialogs.length - 1] === element;
}

/**
 * 对话框和抽屉共用的键盘行为：Esc 关闭，Tab 留在面板里，关闭后把焦点还给打开它的元素。
 * 只有焦点在面板里时才响应，所以叠在一起的对话框里只有最上面那个会关。
 */
export function useDialogFocus<T extends HTMLElement>(
  panel: RefObject<T | null>,
  onClose: () => void,
): void {
  const close = useRef(onClose);
  const previous = useRef<HTMLElement | null>(null);
  const captured = useRef(false);

  // 面板挂载前记下当前焦点：挂载后 autofocus 会把焦点移走，那时再记就晚了
  if (!captured.current) {
    captured.current = true;
    previous.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }

  useEffect(() => {
    close.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const element = panel.current;
    if (!element) return;

    // 焦点不在面板里时放回去：优先放回标了 data-autofocus 的元素（开发模式下效果会跑两遍，
    // 第一遍结束时会先把焦点还给打开它的元素）
    if (!element.contains(document.activeElement)) {
      const preferred = element.querySelector<HTMLElement>('[data-autofocus]');
      (preferred ?? element.querySelector<HTMLElement>(FOCUSABLE))?.focus();
    }

    const onKeyDown = (event: KeyboardEvent): void => {
      if (!ownsFocus(element)) return;

      if (event.key === 'Escape') {
        event.preventDefault();
        close.current();
        return;
      }
      if (event.key !== 'Tab') return;

      const items = [...element.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
        (item) => item.offsetParent !== null,
      );
      if (items.length === 0) return;

      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      const inside = active !== null && element.contains(active);
      if (event.shiftKey && (!inside || active === first)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (!inside || active === last)) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      const target = previous.current;
      if (target && document.contains(target)) target.focus();
    };
  }, [panel]);
}

interface ModalProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}

/** 居中的对话框，宽 640px。Esc 或点遮罩关闭。 */
export default function Modal({ title, onClose, children, footer }: ModalProps) {
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const { t } = useI18n();
  useDialogFocus(panel, onClose);

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="flex max-h-full w-full max-w-[640px] flex-col overflow-hidden rounded-lg border border-line bg-surface text-text"
      >
        <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line px-4">
          <h2 id={titleId} className="min-w-0 flex-1 truncate text-[20px] font-semibold">
            {title}
          </h2>
          <IconButton label={t('common.close')} onClick={onClose}>
            <X className="h-4 w-4" aria-hidden="true" />
          </IconButton>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">{children}</div>
        {footer && (
          <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-line px-4 py-3">
            {footer}
          </footer>
        )}
      </div>
    </div>,
    document.body,
  );
}
