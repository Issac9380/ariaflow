import type { InputHTMLAttributes, ReactNode, Ref } from 'react';

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  leading?: ReactNode;
  trailing?: ReactNode;
  ref?: Ref<HTMLInputElement>;
}

/** 单行输入框：外面的框负责边框和焦点环，里面只有文字。 */
export default function Input({ leading, trailing, className = '', ref, ...rest }: InputProps) {
  return (
    <div
      className={`flex h-9 items-center gap-2 rounded-md border border-control bg-surface-2 px-3 transition-colors focus-within:border-focus focus-within:outline-2 focus-within:outline-offset-1 focus-within:outline-focus ${className}`}
    >
      {leading && <span className="shrink-0 text-text-3">{leading}</span>}
      <input
        ref={ref}
        className="min-w-0 flex-1 bg-transparent text-[14px] text-text placeholder:text-text-3 focus:outline-none"
        {...rest}
      />
      {trailing && <span className="shrink-0">{trailing}</span>}
    </div>
  );
}
