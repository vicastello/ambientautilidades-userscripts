/**
 * Volt — Fidelity slider.
 * 0..1 with tick labels (mapped by the caller to e.g. "Criativo / Fiel").
 */

import { useId } from 'react';

interface SliderProps {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  leftLabel?: string;
  rightLabel?: string;
  valueLabel?: string;
}

export function Slider({
  label,
  value,
  onChange,
  min = 0,
  max = 1,
  step = 0.1,
  leftLabel,
  rightLabel,
  valueLabel,
}: SliderProps) {
  const id = useId();
  return (
    <div className="volt-slider-wrap">
      <div className="volt-slider-head">
        <label htmlFor={id} className="volt-field-label" style={{ margin: 0 }}>
          {label}
        </label>
        <span className="volt-slider-value">
          {valueLabel ?? value.toFixed(1)}
        </span>
      </div>
      <input
        id={id}
        type="range"
        className="volt-slider"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      {(leftLabel || rightLabel) && (
        <div className="volt-slider-ticks">
          <span>{leftLabel}</span>
          <span>{rightLabel}</span>
        </div>
      )}
    </div>
  );
}
