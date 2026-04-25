/**
 * Volt — Banner promocional.
 *
 * Busca o banner ativo via `banner:get` → backend `/banner/current`.
 * Dispensável: armazena `id` em `chrome.storage.local.voltDismissedBanners`
 * — uma vez dispensado, não renderiza até o backend publicar um banner novo.
 *
 * Variants:
 *   - upgrade       → primary gradient, ícone raio
 *   - announcement  → neutral, ícone megafone
 *   - tip           → success, ícone lâmpada
 */

import { useEffect, useState } from 'react';
import { sendMessage } from '@/shared/messages';
import { storage } from '@/shared/storage';
import type { Banner } from '@/shared/types';

interface VoltBannerProps {
  /** Compact mode (content panel): menor, sem imagem, CTA compacto. */
  compact?: boolean;
  className?: string;
}

type Status = 'loading' | 'hidden' | 'ready';

export function VoltBanner({ compact = false, className = '' }: VoltBannerProps) {
  const [status, setStatus] = useState<Status>('loading');
  const [banner, setBanner] = useState<Banner | null>(null);

  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        const [data, dismissed] = await Promise.all([
          sendMessage({ type: 'banner:get' }),
          storage.get('voltDismissedBanners'),
        ]);
        if (cancelled) return;

        if (!data) {
          setStatus('hidden');
          return;
        }
        const dismissedIds = dismissed ?? [];
        if (data.dismissible && dismissedIds.includes(data.id)) {
          setStatus('hidden');
          return;
        }
        setBanner(data);
        setStatus('ready');
      } catch {
        if (!cancelled) setStatus('hidden');
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  async function handleDismiss() {
    if (!banner) return;
    try {
      const prev = (await storage.get('voltDismissedBanners')) ?? [];
      if (!prev.includes(banner.id)) {
        await storage.set('voltDismissedBanners', [...prev, banner.id]);
      }
    } catch {
      /* non-fatal */
    }
    setStatus('hidden');
  }

  function handleCta() {
    if (!banner) return;
    try {
      if (chrome?.tabs?.create) {
        chrome.tabs.create({ url: banner.ctaUrl });
      } else {
        window.open(banner.ctaUrl, '_blank', 'noopener,noreferrer');
      }
    } catch {
      window.open(banner.ctaUrl, '_blank', 'noopener,noreferrer');
    }
  }

  if (status !== 'ready' || !banner) return null;

  const variantStyles = getVariantStyles(banner.variant);

  return (
    <aside
      className={
        'relative overflow-hidden rounded-volt-lg border shadow-volt-sm ' +
        variantStyles.container +
        ' ' +
        (compact ? 'p-3' : 'p-4') +
        ' ' +
        className
      }
      aria-label={`Destaque Volt: ${banner.title}`}
    >
      {banner.dismissible && (
        <button
          type="button"
          aria-label="Dispensar"
          onClick={handleDismiss}
          className="absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded-volt-full text-volt-text-dim transition-colors hover:bg-volt-neutral-800/60 hover:text-volt-text"
        >
          <svg
            viewBox="0 0 24 24"
            width={14}
            height={14}
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <path d="M18 6 6 18" />
            <path d="m6 6 12 12" />
          </svg>
        </button>
      )}

      <div className={'flex items-start gap-3 ' + (banner.dismissible ? 'pr-6' : '')}>
        <div
          className={
            'flex shrink-0 items-center justify-center rounded-volt-md ' +
            variantStyles.icon +
            ' ' +
            (compact ? 'h-7 w-7' : 'h-9 w-9')
          }
          aria-hidden
        >
          <VariantIcon variant={banner.variant} />
        </div>

        <div className="min-w-0 flex-1">
          <p
            className={
              'font-semibold text-volt-text ' +
              (compact ? 'text-[13px] leading-tight' : 'text-[14px] leading-snug')
            }
          >
            {banner.title}
          </p>
          <p
            className={
              'mt-0.5 text-volt-text-dim ' +
              (compact ? 'text-[12px] leading-snug' : 'text-[12.5px] leading-snug')
            }
          >
            {banner.subtitle}
          </p>
          <button
            type="button"
            onClick={handleCta}
            className={
              'mt-2 inline-flex items-center gap-1 rounded-volt-md px-3 py-1.5 text-[12px] font-semibold transition-colors ' +
              variantStyles.cta
            }
          >
            {banner.ctaText}
            <svg
              viewBox="0 0 24 24"
              width={12}
              height={12}
              fill="none"
              stroke="currentColor"
              strokeWidth={2.5}
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
            >
              <path d="M5 12h14" />
              <path d="m12 5 7 7-7 7" />
            </svg>
          </button>
        </div>
      </div>
    </aside>
  );
}

function getVariantStyles(variant: Banner['variant']) {
  switch (variant) {
    case 'upgrade':
      return {
        container:
          'border-volt-primary-600/50 bg-gradient-to-br from-volt-primary-900/40 via-volt-surface to-volt-surface',
        icon: 'bg-volt-primary-600/20 text-volt-primary-300',
        cta: 'bg-volt-primary-600 text-white hover:bg-volt-primary-700',
      };
    case 'tip':
      return {
        container: 'border-volt-success/30 bg-volt-surface',
        icon: 'bg-volt-success/15 text-volt-success',
        cta: 'bg-volt-success text-white hover:brightness-110',
      };
    case 'announcement':
    default:
      return {
        container: 'border-volt-border bg-volt-surface',
        icon: 'bg-volt-neutral-800 text-volt-spark-400',
        cta: 'bg-volt-neutral-800 text-volt-text hover:bg-volt-neutral-700',
      };
  }
}

function VariantIcon({ variant }: { variant: Banner['variant'] }) {
  if (variant === 'upgrade') {
    // Lightning bolt
    return (
      <svg
        viewBox="0 0 24 24"
        width={18}
        height={18}
        fill="currentColor"
        stroke="none"
        aria-hidden
      >
        <path d="M13 2 3 14h7l-1 8 10-12h-7l1-8z" />
      </svg>
    );
  }
  if (variant === 'tip') {
    // Lightbulb
    return (
      <svg
        viewBox="0 0 24 24"
        width={16}
        height={16}
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <path d="M15 14c.2-1 .7-1.7 1.5-2.5C17.7 10.2 18 9 18 8a6 6 0 0 0-12 0c0 1 .2 2.2 1.5 3.5.8.8 1.3 1.5 1.5 2.5" />
        <path d="M9 18h6" />
        <path d="M10 22h4" />
      </svg>
    );
  }
  // announcement — megafone
  return (
    <svg
      viewBox="0 0 24 24"
      width={16}
      height={16}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="m3 11 18-5v12L3 14v-3z" />
      <path d="M11.6 16.8a3 3 0 1 1-5.8-1.6" />
    </svg>
  );
}
