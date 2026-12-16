import { X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../i18n';
import { useDialogFocus } from './Modal';
import IconButton from './ui/IconButton';

interface DrawerProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
}

/** 从右侧滑入的抽屉，宽 420px。Esc 或点遮罩关闭。 */
export default function Drawer({ title, onClose, children }: DrawerProps) {
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const { t } = useI18n();
  const [shown, setShown] = useState(false);
  useDialogFocus(panel, onClose);

  // 下一帧再撤掉位移，否则挂载和动画会在同一帧里完成，看不到滑动
  useEffect(() => {
    const frame = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  return createPortal(
    <div
      className={`fixed inset-0 z-40 flex justify-end bg-scrim transition-opacity duration-200 motion-reduce:transition-none ${
        shown ? 'opacity-100' : 'opacity-0'
      }`}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={`flex h-full w-[420px] max-w-full flex-col border-l border-line bg-surface text-text transition-transform duration-200 ease-out motion-reduce:transition-none ${
          shown ? 'translate-x-0' : 'translate-x-full'
        }`}
      >
        <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line px-4">
          <h2
            id={titleId}
            className="min-w-0 flex-1 truncate text-[20px] font-semibold"
            title={title}
          >
            {title}
          </h2>
          <IconButton label={t('common.close')} onClick={onClose}>
            <X className="h-4 w-4" aria-hidden="true" />
          </IconButton>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
      </div>
    </div>,
    document.body,
  );
}
