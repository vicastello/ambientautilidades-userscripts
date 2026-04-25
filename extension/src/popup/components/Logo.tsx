/**
 * Volt — Logo component.
 * Renders the bolt mark (icon-only) or wordmark (bolt + "Volt" text).
 */

import { type CSSProperties } from 'react';

type Variant = 'mark' | 'wordmark';

interface LogoProps {
  variant?: Variant;
  /** Pixel size — for `mark` this is width=height; for `wordmark` this is the height */
  size?: number;
  className?: string;
  style?: CSSProperties;
  title?: string;
}

export function Logo({
  variant = 'wordmark',
  size = 28,
  className,
  style,
  title = 'Volt',
}: LogoProps) {
  if (variant === 'mark') {
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 24 24"
        width={size}
        height={size}
        fill="none"
        role="img"
        aria-label={title}
        className={className}
        style={{ color: 'var(--volt-primary-500)', ...style }}
      >
        <path d="M13 2L3 14h7l-1 8 10-12h-7l1-8z" fill="currentColor" />
      </svg>
    );
  }

  // wordmark
  const height = size;
  const width = (size / 32) * 120;
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 120 32"
      width={width}
      height={height}
      fill="none"
      role="img"
      aria-label={title}
      className={className}
      style={style}
    >
      <path
        d="M16 4L8 16h5l-1 8 8-12h-5l1-8z"
        fill="var(--volt-primary-500)"
      />
      <text
        x="30"
        y="22"
        fontFamily="Inter, system-ui, sans-serif"
        fontWeight="700"
        fontSize="20"
        fill="var(--volt-text)"
        letterSpacing="-0.5"
      >
        Volt
      </text>
    </svg>
  );
}
