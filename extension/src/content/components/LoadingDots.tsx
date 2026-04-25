/**
 * Volt — Loading indicator (3 pulsing dots).
 * Uses CSS keyframes defined in content styles.css.
 */

interface LoadingDotsProps {
  label?: string;
}

export function LoadingDots({ label }: LoadingDotsProps) {
  return (
    <span
      className="volt-row"
      style={{ color: 'var(--volt-text-dim)', gap: 8 }}
      role="status"
      aria-live="polite"
    >
      <span className="volt-dots" aria-hidden="true">
        <span />
        <span />
        <span />
      </span>
      {label ? <span className="volt-muted">{label}</span> : null}
    </span>
  );
}
