import logoUrl from '../assets/logo.svg';

interface LogoProps {
  size?: number;
  className?: string;
}

/** 品牌标记。 */
export default function Logo({ size = 28, className = '' }: LogoProps) {
  return (
    <img
      src={logoUrl}
      alt="AriaFlow"
      width={size}
      height={size}
      draggable={false}
      className={`shrink-0 select-none ${className}`}
    />
  );
}
