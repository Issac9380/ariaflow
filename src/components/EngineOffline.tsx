import { WifiOff } from 'lucide-react';
import { useState } from 'react';
import { useI18n } from '../i18n';
import Button from './ui/Button';

/** 引擎未连接：显示原因和怎么修。点“重新连接”重新启动引擎；引擎恢复后自动回到正常界面。 */
export default function EngineOffline({
  reason,
  onRetry,
}: {
  reason: string | null;
  /** 后端应答后才结束；失败时后端会弹提示。 */
  onRetry: () => Promise<void>;
}) {
  const { t } = useI18n();
  // 后端应答前按钮不可再点：重复点击只会得到“已在启动”的报错。
  const [pending, setPending] = useState(false);

  const retry = (): void => {
    setPending(true);
    void onRetry().finally(() => setPending(false));
  };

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
      <Button onClick={retry} disabled={pending}>
        {t('engine.offline.retry')}
      </Button>
      <p className="max-w-md text-[13px] text-text-3">{t('engine.offline.hint')}</p>
    </div>
  );
}
