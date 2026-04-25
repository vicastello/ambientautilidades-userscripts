/**
 * Volt — Screen layout component.
 * Consistent header (logo + optional back), centered scrollable content.
 */

import { type ReactNode } from 'react';
import { Logo } from './Logo';

interface ScreenProps {
  children: ReactNode;
  onBack?: () => void;
  /** Render a footer area (e.g. bottom link). */
  footer?: ReactNode;
  /** Hide the header entirely (e.g. full-screen loading). */
  hideHeader?: boolean;
}

function BackIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M19 12H5" />
      <path d="M12 19l-7-7 7-7" />
    </svg>
  );
}

export function Screen({ children, onBack, footer, hideHeader }: ScreenProps) {
  return (
    <div className="flex min-h-[520px] w-[380px] flex-col bg-volt-bg text-volt-text">
      {!hideHeader && (
        <header className="flex items-center gap-2 border-b border-volt-border px-5 py-4">
          {onBack ? (
            <button
              type="button"
              onClick={onBack}
              aria-label="Voltar"
              className="mr-1 inline-flex h-8 w-8 items-center justify-center rounded-volt-md text-volt-neutral-300 hover:bg-volt-neutral-800/60 hover:text-volt-neutral-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-volt-primary-500"
            >
              <BackIcon />
            </button>
          ) : null}
          <Logo variant="wordmark" size={24} />
        </header>
      )}

      <main className="flex flex-1 flex-col px-5 py-5">{children}</main>

      {footer && (
        <footer className="border-t border-volt-border px-5 py-3 text-center text-[12px] text-volt-neutral-400">
          {footer}
        </footer>
      )}
    </div>
  );
}
