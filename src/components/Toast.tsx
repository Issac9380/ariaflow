import { CircleAlert, Info, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useI18n } from '../i18n';
import { useEngine } from '../lib/store';
import type { Toast as ToastModel } from '../lib/types';
import IconButton from './ui/IconButton';

/** 单条提示：指针停在上面或焦点在里面时暂停倒计时，移开后重新计时。 */
function ToastItem({ toast }: { toast: ToastModel }) {
  const { dismissToast, holdToast, releaseToast } = useEngine();
  const { t } = useI18n();
  const [held, setHeld] = useState(false);

  useEffect(() => {
    if (!held) return;
    holdToast(toast.id);
    return () => releaseToast(toast.id, toast.kind);
  }, [held, toast.id, toast.kind, holdToast, releaseToast]);

  return (
    <div
      role={toast.kind === 'error' ? 'alert' : 'status'}
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
      className="pointer-events-auto flex items-start gap-2 rounded-md border border-line bg-surface px-3 py-2.5"
    >
      {toast.kind === 'error' ? (
        <CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-bad" aria-hidden="true" />
      ) : (
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-stream" aria-hidden="true" />
      )}
      <p className="min-w-0 flex-1 text-[14px] break-words text-text">{toast.text}</p>
      <IconButton size="sm" label={t('toast.close')} onClick={() => dismissToast(toast.id)}>
        <X className="h-4 w-4" aria-hidden="true" />
      </IconButton>
    </div>
  );
}

/** 提示条：右下角叠放，信息 5 秒后消失，错误 9 秒后消失（计时在仓库里）。 */
export default function Toast() {
  const { toasts } = useEngine();

  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed right-4 bottom-4 z-[60] flex w-full max-w-sm flex-col gap-2"
    >
      {toasts.map((toast) => (
        <ToastItem key={toast.id} toast={toast} />
      ))}
    </div>
  );
}
