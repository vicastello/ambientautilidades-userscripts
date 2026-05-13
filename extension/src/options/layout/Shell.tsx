/**
 * Volt — Options Shell.
 * Sticky top bar + sidebar nav + main content.
 * Below 768px, the sidebar collapses into a horizontal scroll tab strip above the content.
 */

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Logo } from '@/popup/components/Logo';
import { Button } from '@/popup/components/Button';

const SHOPEE_CHAT_URL = 'https://seller.shopee.com.br/new-webchat/conversations';

export interface ShellNavItem {
  id: string;
  label: string;
}

interface ShellProps {
  nav: ShellNavItem[];
  activeId: string;
  onSelect: (id: string) => void;
  userEmail: string;
  onLogout: () => void | Promise<void>;
  children: ReactNode;
}

export function Shell({
  nav,
  activeId,
  onSelect,
  userEmail,
  onLogout,
  children,
}: ShellProps) {
  const [loggingOut, setLoggingOut] = useState(false);
  const activeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    // Keep the active pill visible in the horizontal (mobile) tab strip.
    activeRef.current?.scrollIntoView({
      behavior: 'smooth',
      inline: 'center',
      block: 'nearest',
    });
  }, [activeId]);

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await onLogout();
    } finally {
      setLoggingOut(false);
    }
  }

  function openShopeeChat() {
    window.open(SHOPEE_CHAT_URL, '_blank', 'noopener,noreferrer');
  }

  return (
    <div className="min-h-screen bg-volt-bg text-volt-text">
      {/* Top bar */}
      <header className="sticky top-0 z-30 border-b border-volt-border bg-volt-bg/80 backdrop-blur">
        <div className="mx-auto flex max-w-[1100px] items-center gap-4 px-4 py-3 sm:px-6">
          <a
            href="#main"
            className="sr-only focus:not-sr-only focus:rounded-volt-md focus:bg-volt-primary-600 focus:px-3 focus:py-1.5 focus:text-white"
          >
            Pular para o conteúdo
          </a>
          <Logo variant="wordmark" size={26} />
          <span className="ml-2 hidden rounded-volt-full border border-volt-border bg-volt-surface px-2 py-0.5 text-[11px] font-medium uppercase tracking-wide text-volt-text-dim sm:inline-flex">
            Configurações
          </span>
          <div className="ml-auto flex items-center gap-3">
            <span
              className="hidden max-w-[220px] truncate text-[13px] text-volt-text-dim sm:inline"
              title={userEmail}
            >
              {userEmail}
            </span>
            <Button
              variant="secondary"
              size="sm"
              onClick={openShopeeChat}
            >
              Abrir Shopee
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={handleLogout}
              loading={loggingOut}
              disabled={loggingOut}
            >
              Sair
            </Button>
          </div>
        </div>
      </header>

      {/* Layout */}
      <div className="mx-auto flex max-w-[1100px] flex-col gap-6 px-4 py-6 sm:px-6 md:flex-row md:gap-8 md:py-8">
        {/* Sidebar (desktop) + horizontal tabs (mobile) */}
        <nav
          aria-label="Seções de configuração"
          className="md:w-[240px] md:shrink-0"
        >
          {/* Mobile: horizontal scroll tabs */}
          <ul
            role="tablist"
            aria-orientation="horizontal"
            className="-mx-4 flex gap-1 overflow-x-auto px-4 pb-1 md:hidden"
          >
            {nav.map((item) => {
              const active = item.id === activeId;
              return (
                <li key={item.id} className="shrink-0">
                  <button
                    ref={active ? activeRef : null}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => onSelect(item.id)}
                    className={[
                      'rounded-volt-full px-3 py-1.5 text-[13px] font-medium transition-colors',
                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-volt-primary-500',
                      active
                        ? 'bg-volt-primary-600 text-white shadow-volt-sm'
                        : 'bg-volt-surface text-volt-neutral-300 hover:bg-volt-neutral-700/60 hover:text-volt-neutral-100',
                    ].join(' ')}
                  >
                    {item.label}
                  </button>
                </li>
              );
            })}
          </ul>

          {/* Desktop: vertical list */}
          <ul
            role="tablist"
            aria-orientation="vertical"
            className="sticky top-[72px] hidden flex-col gap-1 md:flex"
          >
            {nav.map((item) => {
              const active = item.id === activeId;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => onSelect(item.id)}
                    className={[
                      'flex w-full items-center gap-2 rounded-volt-md px-3 py-2 text-left text-[13px] font-medium transition-colors',
                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-volt-primary-500',
                      active
                        ? 'bg-volt-primary-600/15 text-volt-primary-300'
                        : 'text-volt-neutral-300 hover:bg-volt-neutral-800/60 hover:text-volt-neutral-100',
                    ].join(' ')}
                  >
                    <span
                      aria-hidden="true"
                      className={
                        'h-1.5 w-1.5 rounded-volt-full ' +
                        (active ? 'bg-volt-primary-400' : 'bg-volt-neutral-600')
                      }
                    />
                    {item.label}
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>

        {/* Main */}
        <main id="main" role="main" className="min-w-0 flex-1">
          <div className="flex flex-col gap-6">{children}</div>
        </main>
      </div>

      <footer className="mx-auto max-w-[1100px] px-4 pb-10 pt-4 text-center text-[12px] text-volt-text-dim sm:px-6">
        Volt · Assistente para vendedores Shopee
      </footer>
    </div>
  );
}
