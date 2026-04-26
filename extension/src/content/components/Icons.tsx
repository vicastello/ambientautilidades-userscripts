/**
 * Volt — Inline SVG icons (Lucide-inspired, hand-inlined to avoid a
 * runtime dep and stay CSP-safe inside the shadow root).
 * All icons inherit currentColor.
 */

type IconProps = { size?: number; className?: string; title?: string };

function base(size: number, title?: string, className?: string) {
  return {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 2,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    className,
    role: 'img' as const,
    'aria-label': title,
    'aria-hidden': title ? undefined : true,
  };
}

export function Sparkles({ size = 16, className, title }: IconProps) {
  return (
    <svg {...base(size, title, className)}>
      <path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z" />
      <path d="M5 3v4" />
      <path d="M19 17v4" />
      <path d="M3 5h4" />
      <path d="M17 19h4" />
    </svg>
  );
}

export function Send({ size = 16, className, title }: IconProps) {
  return (
    <svg {...base(size, title, className)}>
      <path d="M22 2 11 13" />
      <path d="M22 2 15 22l-4-9-9-4Z" />
    </svg>
  );
}

export function Copy({ size = 16, className, title }: IconProps) {
  return (
    <svg {...base(size, title, className)}>
      <rect x="9" y="9" width="13" height="13" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );
}

export function RefreshCw({ size = 16, className, title }: IconProps) {
  return (
    <svg {...base(size, title, className)}>
      <path d="M3 12a9 9 0 0 1 15-6.7L21 8" />
      <path d="M21 3v5h-5" />
      <path d="M21 12a9 9 0 0 1-15 6.7L3 16" />
      <path d="M3 21v-5h5" />
    </svg>
  );
}

export function Trash({ size = 16, className, title }: IconProps) {
  return (
    <svg {...base(size, title, className)}>
      <path d="M3 6h18" />
      <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
      <path d="M19 6 18 20a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
    </svg>
  );
}

export function X({ size = 16, className, title }: IconProps) {
  return (
    <svg {...base(size, title, className)}>
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </svg>
  );
}

export function Minus({ size = 16, className, title }: IconProps) {
  return (
    <svg {...base(size, title, className)}>
      <path d="M5 12h14" />
    </svg>
  );
}

export function Bolt({ size = 18, className, title }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      className={className}
      role="img"
      aria-label={title ?? 'Volt'}
    >
      <path d="M13 2 3 14h7l-1 8 10-12h-7l1-8Z" />
    </svg>
  );
}

export function ChevronDown({ size = 14, className, title }: IconProps) {
  return (
    <svg {...base(size, title, className)}>
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

export function ChevronUp({ size = 14, className, title }: IconProps) {
  return (
    <svg {...base(size, title, className)}>
      <path d="m18 15-6-6-6 6" />
    </svg>
  );
}

/**
 * "Insert into field" — arrow pointing down into a horizontal line
 * (Lucide ArrowDownToLine).
 */
export function ArrowDownToLine({ size = 14, className, title }: IconProps) {
  return (
    <svg {...base(size, title, className)}>
      <path d="M12 17V3" />
      <path d="m6 11 6 6 6-6" />
      <path d="M19 21H5" />
    </svg>
  );
}
