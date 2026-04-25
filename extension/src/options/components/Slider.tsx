/**
 * Volt — Slider (Options).
 * Range input with value readout and tick marks.
 * Keyboard-accessible by default via native <input type=range>.
 */

import { useId, type ChangeEvent } from 'react';

interface SliderProps {
  label: string;
  value: number;
  onChange: (next: number) => void;
  min: number;
  max: number;
  step: number;
  /** Rendered to the right of the label — typically the current value. */
  valueLabel?: string;
  helperText?: string;
  /** Optional labels shown below the track, left & right. */
  endLabels?: { left: string; right: string };
  /** Number of intermediate tick marks (excluding ends). */
  ticks?: number;
  disabled?: boolean;
  id?: string;
}

export function Slider({
  label,
  value,
  onChange,
  min,
  max,
  step,
  valueLabel,
  helperText,
  endLabels,
  ticks = 0,
  disabled,
  id,
}: SliderProps) {
  const reactId = useId();
  const inputId = id ?? `volt-slider-${reactId}`;
  const helperId = `${inputId}-desc`;

  function onInput(e: ChangeEvent<HTMLInputElement>) {
    onChange(Number(e.currentTarget.value));
  }

  const pct = ((value - min) / (max - min)) * 100;

  return (
    <div className="flex flex-col">
      <div className="flex items-baseline justify-between gap-2">
        <label
          htmlFor={inputId}
          className="text-[12px] font-medium text-volt-neutral-400"
        >
          {label}
        </label>
        {valueLabel != null && (
          <span
            className="rounded-volt-sm bg-volt-neutral-800 px-2 py-0.5 text-[12px] font-semibold tabular-nums text-volt-primary-300"
            aria-hidden="true"
          >
            {valueLabel}
          </span>
        )}
      </div>

      <div className="mt-2">
        <input
          id={inputId}
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={onInput}
          disabled={disabled}
          aria-describedby={helperText ? helperId : undefined}
          aria-valuetext={valueLabel}
          className="volt-slider h-2 w-full cursor-pointer appearance-none rounded-volt-full bg-volt-neutral-800 disabled:cursor-not-allowed disabled:opacity-50"
          style={{
            background: `linear-gradient(to right, var(--volt-primary-600) 0%, var(--volt-primary-600) ${pct}%, var(--volt-neutral-800) ${pct}%, var(--volt-neutral-800) 100%)`,
          }}
        />
        {ticks > 0 && (
          <div className="mt-1 flex w-full justify-between px-0.5" aria-hidden="true">
            {Array.from({ length: ticks + 2 }).map((_, i) => (
              <span
                key={i}
                className="h-1 w-[2px] rounded-volt-full bg-volt-neutral-700"
              />
            ))}
          </div>
        )}
        {endLabels && (
          <div
            className="mt-1 flex w-full justify-between text-[11px] text-volt-text-dim"
            aria-hidden="true"
          >
            <span>{endLabels.left}</span>
            <span>{endLabels.right}</span>
          </div>
        )}
      </div>

      {helperText && (
        <p id={helperId} className="mt-2 text-[12px] text-volt-text-dim">
          {helperText}
        </p>
      )}

      <style>
        {`
        .volt-slider::-webkit-slider-thumb {
          -webkit-appearance: none;
          appearance: none;
          width: 18px;
          height: 18px;
          border-radius: 9999px;
          background: var(--volt-primary-500);
          border: 2px solid var(--volt-neutral-900);
          box-shadow: var(--volt-shadow-sm);
          cursor: pointer;
          transition: transform 120ms ease;
        }
        .volt-slider::-webkit-slider-thumb:hover {
          transform: scale(1.08);
        }
        .volt-slider:focus-visible::-webkit-slider-thumb {
          box-shadow: var(--volt-shadow-glow);
        }
        .volt-slider::-moz-range-thumb {
          width: 18px;
          height: 18px;
          border-radius: 9999px;
          background: var(--volt-primary-500);
          border: 2px solid var(--volt-neutral-900);
          box-shadow: var(--volt-shadow-sm);
          cursor: pointer;
        }
        .volt-slider:focus-visible::-moz-range-thumb {
          box-shadow: var(--volt-shadow-glow);
        }
        `}
      </style>
    </div>
  );
}
