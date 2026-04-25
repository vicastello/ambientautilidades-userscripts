/**
 * Volt — Button component.
 * Variants + sizes tokenized via Tailwind theme (see tailwind.config.ts).
 */

import {
  forwardRef,
  type ButtonHTMLAttributes,
  type ReactNode,
} from 'react';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';
type Size = 'sm' | 'md' | 'lg';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  loading?: boolean;
  fullWidth?: boolean;
  leadingIcon?: ReactNode;
  trailingIcon?: ReactNode;
}

const VARIANT_CLASSES: Record<Variant, string> = {
  primary:
    'bg-volt-primary-500 text-white hover:bg-volt-primary-600 active:bg-volt-primary-700 focus-visible:ring-volt-primary-500',
  secondary:
    'bg-white/[0.08] text-white border border-white/[0.16] hover:bg-white/[0.12] hover:border-white/[0.24] focus-visible:ring-volt-primary-500',
  ghost:
    'bg-transparent text-volt-text-secondary hover:bg-white/[0.06] hover:text-white focus-visible:ring-volt-primary-500',
  danger:
    'bg-volt-danger text-white hover:brightness-110 focus-visible:ring-volt-danger',
};

const SIZE_CLASSES: Record<Size, string> = {
  sm: 'h-8 px-4 text-[13px] font-semibold',
  md: 'h-10 px-5 text-[14px] font-semibold',
  lg: 'h-12 px-6 text-[15px] font-semibold',
};

function Spinner({ size }: { size: Size }) {
  const dim = size === 'sm' ? 14 : size === 'md' ? 16 : 18;
  return (
    <svg
      className="animate-spin"
      width={dim}
      height={dim}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <circle
        cx="12"
        cy="12"
        r="10"
        stroke="currentColor"
        strokeOpacity="0.25"
        strokeWidth="3"
      />
      <path
        d="M22 12a10 10 0 0 0-10-10"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
      />
    </svg>
  );
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'primary',
    size = 'md',
    loading = false,
    fullWidth = false,
    leadingIcon,
    trailingIcon,
    className,
    children,
    disabled,
    type = 'button',
    ...rest
  },
  ref
) {
  const isDisabled = disabled || loading;
  // Pill rounded por default (radius-full é o padrão Volt em CTAs).
  const classes = [
    'inline-flex items-center justify-center gap-2 rounded-volt-full',
    'transition-all duration-150 ease-[cubic-bezier(0.4,0,0.2,1)]',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-volt-bg',
    'disabled:opacity-50 disabled:cursor-not-allowed',
    VARIANT_CLASSES[variant],
    SIZE_CLASSES[size],
    fullWidth ? 'w-full' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <button
      ref={ref}
      type={type}
      className={classes}
      disabled={isDisabled}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? <Spinner size={size} /> : leadingIcon}
      <span>{children}</span>
      {!loading && trailingIcon}
    </button>
  );
});
