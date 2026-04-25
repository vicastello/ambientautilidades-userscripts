/**
 * Volt — Segmented control (Options).
 * role=radiogroup, arrow-key navigation, token-only styling.
 */

import { useId, useRef, type KeyboardEvent } from 'react';

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
}

interface SegmentedProps<T extends string> {
  label: string;
  /** Hide the visible label (still used for aria). */
  hideLabel?: boolean;
  options: Array<SegmentedOption<T>>;
  value: T;
  onChange: (next: T) => void;
  name?: string;
  disabled?: boolean;
}

export function Segmented<T extends string>({
  label,
  hideLabel,
  options,
  value,
  onChange,
  name,
  disabled,
}: SegmentedProps<T>) {
  const groupId = useId();
  const groupName = name ?? `volt-segmented-${groupId}`;
  const btnRefs = useRef<Array<HTMLButtonElement | null>>([]);

  function focusIndex(i: number) {
    const count = options.length;
    const next = ((i % count) + count) % count;
    btnRefs.current[next]?.focus();
    onChange(options[next].value);
  }

  function onKeyDown(e: KeyboardEvent<HTMLButtonElement>, idx: number) {
    if (disabled) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault();
      focusIndex(idx + 1);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault();
      focusIndex(idx - 1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      focusIndex(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      focusIndex(options.length - 1);
    }
  }

  return (
    <div className="flex flex-col">
      <span
        id={`${groupName}-label`}
        className={
          hideLabel
            ? 'sr-only'
            : 'mb-[6px] text-[12px] font-medium text-volt-neutral-400'
        }
      >
        {label}
      </span>
      <div
        role="radiogroup"
        aria-labelledby={`${groupName}-label`}
        aria-disabled={disabled || undefined}
        className="inline-flex w-full max-w-full flex-wrap gap-1 rounded-volt-md border border-volt-neutral-700 bg-volt-neutral-800 p-1"
      >
        {options.map((opt, idx) => {
          const selected = opt.value === value;
          return (
            <button
              key={opt.value}
              ref={(el) => {
                btnRefs.current[idx] = el;
              }}
              type="button"
              role="radio"
              aria-checked={selected}
              tabIndex={selected ? 0 : -1}
              disabled={disabled}
              onClick={() => !disabled && onChange(opt.value)}
              onKeyDown={(e) => onKeyDown(e, idx)}
              className={[
                'min-w-[72px] flex-1 rounded-volt-sm px-3 py-1.5 text-[13px] font-medium transition-colors',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-volt-primary-500',
                'disabled:cursor-not-allowed disabled:opacity-50',
                selected
                  ? 'bg-volt-primary-600 text-white shadow-volt-sm'
                  : 'bg-transparent text-volt-neutral-300 hover:bg-volt-neutral-700/60 hover:text-volt-neutral-100',
              ].join(' ')}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
