import { CircleAlert, Info, X } from 'lucide-react';
import { useI18n } from '../i18n';
import { useEngine } from '../lib/store';
import IconButton from './ui/IconButton';

/** 提示条：右下角叠放，信息 5 秒后消失，错误 9 秒后消失（计时在仓库里）。 */
export default function Toast() {
  const { toasts, dismissToast } = useEngine();
  const { t } = useI18n();

  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed right-4 bottom-4 z-[60] flex w-full max-w-sm flex-col gap-2"
    >
      {toasts.map((toast) => (
        <div
          key={toast.id}
          role={toast.kind === 'error' ? 'alert' : 'status'}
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
      ))}
    </div>
  );
}
