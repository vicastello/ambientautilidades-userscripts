/**
 * Volt — Segmented control.
 *
 * Radio-group semantics. Keyboard: arrow keys cycle, Space/Enter selects
 * (native button click handles Enter/Space by default).
 */

import { type ReactNode } from 'react';

export interface SegmentedOption<V extends string> {
  value: V;
  label: string;
  icon?: ReactNode;
}

interface SegmentedProps<V extends string> {
  name: string;
  value: V;
  options: SegmentedOption<V>[];
  onChange: (v: V) => void;
  ariaLabel?: string;
}

export function Segmented<V extends string>({
  name,
  value,
  options,
  onChange,
  ariaLabel,
}: SegmentedProps<V>) {
  return (
    <div
      className="volt-segmented"
      role="radiogroup"
      aria-label={ariaLabel ?? name}
    >
      {options.map((opt) => {
        const checked = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            className="volt-segmented-option"
            onClick={() => onChange(opt.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
                e.preventDefault();
                const idx = options.findIndex((o) => o.value === value);
                const next = options[(idx + 1) % options.length];
                if (next) onChange(next.value);
              } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
                e.preventDefault();
                const idx = options.findIndex((o) => o.value === value);
                const prev = options[(idx - 1 + options.length) % options.length];
                if (prev) onChange(prev.value);
              }
            }}
          >
            {opt.icon ? (
              <span style={{ marginRight: 4, verticalAlign: 'middle' }}>
                {opt.icon}
              </span>
            ) : null}
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
