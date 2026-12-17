import { ArrowUpDown, Check } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useI18n } from '../i18n';
import type { SortKey } from '../lib/aria2';
import Button from './ui/Button';

const OPTIONS: SortKey[] = ['default', 'name', 'size'];

interface SortMenuProps {
  value: SortKey;
  onChange: (value: SortKey) => void;
}

/** 顶栏的排序菜单：点开选一种排序，方向键切换，Esc、Tab 或点外面关闭，焦点回到按钮。 */
export default function SortMenu({ value, onChange }: SortMenuProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const items = useRef<(HTMLButtonElement | null)[]>([]);
  const menuId = useId();

  const close = useCallback((): void => {
    setOpen(false);
    trigger.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    items.current[OPTIONS.indexOf(value)]?.focus();

    const onPointerDown = (event: PointerEvent): void => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, value, close]);

  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const current = OPTIONS.findIndex((_, index) => items.current[index] === document.activeElement);
    const move = (to: number): void => {
      event.preventDefault();
      items.current[(to + OPTIONS.length) % OPTIONS.length]?.focus();
    };
    switch (event.key) {
      case 'ArrowDown':
        move(current + 1);
        break;
      case 'ArrowUp':
        move(current - 1);
        break;
      case 'Home':
        move(0);
        break;
      case 'End':
        move(-1);
        break;
      case 'Tab':
        event.preventDefault();
        close();
        break;
      default:
        break;
    }
  };

  return (
    <div ref={root} className="relative">
      <Button
        ref={trigger}
        variant="ghost"
        size="sm"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={t('topbar.sort.current', { value: t(`topbar.sort.${value}`) })}
        title={t('topbar.sort.current', { value: t(`topbar.sort.${value}`) })}
        icon={<ArrowUpDown className="h-4 w-4" aria-hidden="true" />}
        onClick={() => setOpen((current) => !current)}
      >
        <span className="max-[1040px]:hidden">{t(`topbar.sort.${value}`)}</span>
      </Button>

      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label={t('topbar.sort')}
          onKeyDown={onMenuKeyDown}
          className="absolute right-0 top-full z-30 mt-1 min-w-36 rounded-md border border-line bg-surface py-1 shadow-lg"
        >
          {OPTIONS.map((option, index) => (
            <button
              key={option}
              ref={(element) => {
                items.current[index] = element;
              }}
              type="button"
              role="menuitemradio"
              aria-checked={option === value}
              tabIndex={-1}
              onClick={() => {
                onChange(option);
                close();
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] text-text transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus"
            >
              <Check
                className={`h-3.5 w-3.5 shrink-0 ${option === value ? 'text-stream' : 'invisible'}`}
                aria-hidden="true"
              />
              {t(`topbar.sort.${option}`)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
