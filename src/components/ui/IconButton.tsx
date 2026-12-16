import type { ButtonHTMLAttributes, ReactNode } from 'react';

type Size = 'sm' | 'md';

const sizes: Record<Size, string> = {
  sm: 'h-7 w-7',
  md: 'h-8 w-8',
};

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** 同时用作 aria-label 和悬停提示。 */
  label: string;
  size?: Size;
  children: ReactNode;
}

export default function IconButton({
  label,
  size = 'md',
  type = 'button',
  className = '',
  children,
  ...rest
}: IconButtonProps) {
  return (
    <button
      type={type}
      aria-label={label}
      title={label}
      className={`inline-flex shrink-0 items-center justify-center rounded-md text-text-2 transition-colors hover:bg-surface-2 hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:pointer-events-none disabled:opacity-50 ${sizes[size]} ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
}
