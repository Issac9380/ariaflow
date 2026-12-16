import { WifiOff } from 'lucide-react';
import { useI18n } from '../i18n';

/** 引擎未连接：显示原因和怎么修。引擎恢复后自动回到正常界面。 */
export default function EngineOffline({ reason }: { reason: string | null }) {
  const { t } = useI18n();

  return (
    <div
      role="alert"
      className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-16 text-center"
    >
      <WifiOff className="h-8 w-8 text-bad" aria-hidden="true" />
      <h2 className="text-[16px] font-medium text-text">{t('engine.offline.title')}</h2>
      <p className="max-w-md text-[13px] text-text-2">
        {t('engine.offline.reason', { reason: reason ?? t('engine.offline.unknown') })}
      </p>
      <p className="max-w-md text-[13px] text-text-3">{t('engine.offline.hint')}</p>
    </div>
  );
}
