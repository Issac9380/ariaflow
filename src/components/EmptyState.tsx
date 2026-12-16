import type { ReactNode } from 'react';

interface EmptyStateProps {
  icon: ReactNode;
  title: string;
  hint?: string;
  action?: ReactNode;
}

/** 空状态：一句说明加一个行动邀请。 */
export default function EmptyState({ icon, title, hint, action }: EmptyStateProps) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-16 text-center">
      <div className="text-text-3">{icon}</div>
      <h2 className="text-[16px] font-medium text-text">{title}</h2>
      {hint && <p className="max-w-sm text-[13px] text-text-2">{hint}</p>}
      {action}
    </div>
  );
}
