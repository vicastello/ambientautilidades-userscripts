/**
 * Volt — Logo (oficial).
 * Paths extraídos de voltbr.com/volt-logo-alt-4.svg.
 *  - mark: V estilizada laranja, isolada (ícones, badges, headers compactos)
 *  - wordmark: V laranja + "VOLT" em currentColor (header full-width, splash)
 */

import { type CSSProperties } from 'react';

type Variant = 'mark' | 'wordmark';

interface LogoProps {
  variant?: Variant;
  /** Altura em px. Mark = quadrado size×size; Wordmark = altura, largura proporcional. */
  size?: number;
  className?: string;
  style?: CSSProperties;
  title?: string;
  /** Cor do mark (default = orange Volt). Use 'currentColor' pra herdar do parent. */
  markColor?: string;
}

const VOLT_ORANGE = '#fb700b';

const MARK_PATH =
  'M575,53.62l-74.39,128.85-105.35,182.46-74.39,128.84c-13.76,23.83-48.16,23.83-61.91,0l-64.07-110.97c-6.29-10.89-6.39-24.26-.29-35.23l60.49-104.79c15.48-26.81-3.87-60.32-34.83-60.32h-120.4c-12.77,0-24.57-6.81-30.96-17.87L4.84,53.62C-8.92,29.79,8.28,0,35.8,0h128.14c11.02,0,21.31,5.07,28.03,13.57l87.2,151.03c.88,1.52,1.86,2.97,2.94,4.32,6.72,8.49,17.01,13.55,28.02,13.55h75.47c27.52,0,44.72-29.79,30.96-53.62l-43.43-75.23c-12.25-21.22.04-47.16,22.31-52.59,2.74-.67,5.63-1.03,8.65-1.03h139.98c27.52,0,44.72,29.79,30.96,53.62Z';

// Letras V O L T extraídas (cls-2) — pintadas em currentColor.
const WORDMARK_PATHS = [
  'M990.29,430.21h-46.8c-14.56,0-27.96-7.91-35.01-20.64l-183.75-332.32h87.72l155.72,286h2.08l152.6-286h86.69l-184.26,332.36c-7.05,12.72-20.44,20.6-34.98,20.6Z',
  'M1435.58,434.36c-194.65,0-223.72-21.8-223.72-175.44v-10.38c0-154.16,29.07-175.44,223.72-175.44h15.57c194.65,0,223.72,21.28,223.72,175.44v10.38c0,154.16-29.07,175.44-223.72,175.44h-15.57ZM1448.56,373.63c137.03,0,148.45-9.86,148.45-117.31v-5.71c0-108.48-11.42-117.83-148.45-117.83h-10.38c-136.51,0-148.45,9.34-148.45,117.83v5.71c0,107.44,11.94,117.31,148.45,117.31h10.38Z',
  'M2053.16,430.21h-332.72V77.24h77.34v291.71h255.38v61.25Z',
  'M2218.27,430.21h-77.34V137.97h-162.47v-60.73h402.27v60.73h-162.47v292.23Z',
];

export function Logo({
  variant = 'wordmark',
  size = 28,
  className,
  style,
  title = 'Volt',
  markColor = VOLT_ORANGE,
}: LogoProps) {
  if (variant === 'mark') {
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 600 540"
        width={size}
        height={size}
        role="img"
        aria-label={title}
        className={className}
        style={style}
      >
        <path d={MARK_PATH} fill={markColor} />
      </svg>
    );
  }

  // Wordmark — largura proporcional ao viewBox 2380.74 × 511.65
  const ratio = 2380.74 / 511.65;
  const height = size;
  const width = Math.round(size * ratio);

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 2380.74 511.65"
      width={width}
      height={height}
      role="img"
      aria-label={title}
      className={className}
      style={style}
    >
      <path d={MARK_PATH} fill={markColor} />
      {WORDMARK_PATHS.map((d, i) => (
        <path key={i} d={d} fill="currentColor" />
      ))}
    </svg>
  );
}
