/**
 * Volt — Input component.
 * Anatomy from BRANDING.md:
 *   bg neutral-800, border neutral-700, text neutral-50, placeholder neutral-500
 *   focus: border primary-500, shadow glow
 *   h 40px (md), radius md, px 14px
 *   label: 12px neutral-400 acima, margin 6px
 *   error: border danger, helper text danger
 */

import {
  forwardRef,
  useId,
  useState,
  type InputHTMLAttributes,
  type ReactNode,
} from 'react';

interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> {
  label?: string;
  error?: string | null;
  helperText?: string;
  /** Shows a show/hide password toggle. Forces type to password internally. */
  isPassword?: boolean;
  leadingIcon?: ReactNode;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  {
    label,
    error,
    helperText,
    isPassword = false,
    leadingIcon,
    className,
    id,
    type,
    ...rest
  },
  ref
) {
  const reactId = useId();
  const inputId = id ?? `volt-input-${reactId}`;
  const descId = `${inputId}-desc`;
  const [revealed, setRevealed] = useState(false);

  const hasError = Boolean(error);
  const effectiveType = isPassword ? (revealed ? 'text' : 'password') : type ?? 'text';

  const inputClasses = [
    'w-full rounded-volt-md bg-white/[0.04] text-white',
    'placeholder:text-white/[0.32]',
    'border',
    hasError
      ? 'border-volt-danger focus:border-volt-danger focus:shadow-[0_0_0_3px_rgba(239,68,68,0.24)]'
      : 'border-white/[0.10] focus:border-volt-primary-500 focus:bg-white/[0.06] focus:shadow-volt-glow',
    'outline-none transition-all duration-150',
    'h-11',
    leadingIcon ? 'pl-11' : 'pl-[14px]',
    isPassword ? 'pr-16' : 'pr-[14px]',
    'text-[14px]',
    'disabled:opacity-50 disabled:cursor-not-allowed',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className="flex flex-col">
      {label && (
        <label
          htmlFor={inputId}
          className="mb-[6px] text-[12px] font-medium text-volt-neutral-400"
        >
          {label}
        </label>
      )}
      <div className="relative">
        {leadingIcon && (
          <span
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-volt-neutral-500"
            aria-hidden="true"
          >
            {leadingIcon}
          </span>
        )}
        <input
          ref={ref}
          id={inputId}
          type={effectiveType}
          className={inputClasses}
          aria-invalid={hasError || undefined}
          aria-describedby={error || helperText ? descId : undefined}
          {...rest}
        />
        {isPassword && (
          <button
            type="button"
            onClick={() => setRevealed((v) => !v)}
            className="absolute right-2 top-1/2 -translate-y-1/2 rounded-volt-sm px-2 py-1 text-[12px] text-volt-neutral-400 hover:text-volt-neutral-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-volt-primary-500"
            aria-label={revealed ? 'Ocultar senha' : 'Mostrar senha'}
            tabIndex={-1}
          >
            {revealed ? 'Ocultar' : 'Mostrar'}
          </button>
        )}
      </div>
      {(error || helperText) && (
        <p
          id={descId}
          role={error ? 'alert' : undefined}
          className={[
            'mt-[6px] text-[12px]',
            error ? 'text-volt-danger' : 'text-volt-neutral-500',
          ].join(' ')}
        >
          {error ?? helperText}
        </p>
      )}
    </div>
  );
});
