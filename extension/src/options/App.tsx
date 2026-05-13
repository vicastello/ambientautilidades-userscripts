/**
 * Volt — Options App.
 *
 * Auth boot espelha popup: loading → unauthenticated CTA → authenticated Shell.
 * Estado da `User` autoritativo aqui — passado pra cada section que pode
 * persistir mudanças via `me:patch` e devolver via `onUserUpdated`.
 */

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Logo } from '@/popup/components/Logo';
import { Button } from '@/popup/components/Button';
import { storage } from '@/shared/storage';
import { sendMessage } from '@/shared/messages';
import { clearToken, getCachedUser, getToken, setCachedUser } from '@/shared/auth';
import { api, UnauthorizedError } from '@/shared/api';
import type { User } from '@/shared/types';

import { Shell, type ShellNavItem } from './layout/Shell';
import { ToastProvider } from './components/Toast';
import { AccountSection } from './sections/AccountSection';
import { StoreSection } from './sections/StoreSection';
import { PreferencesSection } from './sections/PreferencesSection';
import { ProviderSection } from './sections/ProviderSection';
import { ByokSection } from './sections/ByokSection';
import { LegalSection } from './sections/LegalSection';
import { AdvancedSection } from './sections/AdvancedSection';

type SectionId =
  | 'account'
  | 'store'
  | 'preferences'
  | 'provider'
  | 'byok'
  | 'legal'
  | 'advanced';

const BASE_NAV: ShellNavItem[] = [
  { id: 'account', label: 'Conta' },
  { id: 'store', label: 'Loja' },
  { id: 'preferences', label: 'Preferências' },
  { id: 'provider', label: 'Provedor de IA' },
  { id: 'byok', label: 'Chave própria (BYOK)' },
  { id: 'legal', label: 'Privacidade (LGPD)' },
];

const ADVANCED_NAV_ITEM: ShellNavItem = {
  id: 'advanced',
  label: 'Avançado',
};

const INTERNAL_ADMIN_EMAILS = new Set([
  'vihcastello@gmail.com',
  'vitorcastello@gmail.com',
]);

const BUILD_ENV =
  (import.meta.env.VITE_VOLT_ENV as string | undefined) ?? 'development';

function isInternalAdmin(email: string | undefined): boolean {
  return INTERNAL_ADMIN_EMAILS.has((email ?? '').trim().toLowerCase());
}

function shouldShowAdvanced(user: User | null): boolean {
  if (BUILD_ENV !== 'production') return true;
  if (isInternalAdmin(user?.email)) return true;
  try {
    return localStorage.getItem('volt:show-advanced') === '1';
  } catch {
    return false;
  }
}

function navFor(user: User | null): ShellNavItem[] {
  return shouldShowAdvanced(user)
    ? [...BASE_NAV, ADVANCED_NAV_ITEM]
    : BASE_NAV;
}

const ALL_NAV: ShellNavItem[] = [
  ...BASE_NAV,
  { id: 'advanced', label: 'Avançado' },
];

type BootStatus = 'loading' | 'unauthenticated' | 'authenticated';

function openPopup() {
  void sendMessage({ type: 'ui:openPopup', payload: { view: 'dashboard' } });
}

export function App() {
  return (
    <ToastProvider>
      <Inner />
    </ToastProvider>
  );
}

function Inner() {
  const [status, setStatus] = useState<BootStatus>('loading');
  const [user, setUser] = useState<User | null>(null);
  const [activeId, setActiveId] = useState<SectionId>('account');
  const nav = useMemo(() => navFor(user), [user]);

  // Hash routing: #store, #preferences, etc. for deep links and history.
  useEffect(() => {
    function applyHash() {
      const raw = window.location.hash.replace(/^#/, '') as SectionId;
      if (ALL_NAV.some((n) => n.id === raw)) {
        setActiveId(raw);
      }
    }
    applyHash();
    window.addEventListener('hashchange', applyHash);
    return () => window.removeEventListener('hashchange', applyHash);
  }, []);

  function navigate(id: string) {
    if (!nav.some((item) => item.id === id)) return;
    setActiveId(id as SectionId);
    if (window.location.hash !== `#${id}`) {
      window.history.replaceState(null, '', `#${id}`);
    }
  }

  // Boot: hydrate user from cache then refresh from /me.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const token = await getToken();
      if (!token) {
        if (!cancelled) setStatus('unauthenticated');
        return;
      }
      const cached = await getCachedUser();
      if (cached && !cancelled) {
        setUser(cached);
        setStatus('authenticated');
      }
      try {
        const fresh = await api.getMe();
        if (cancelled) return;
        await setCachedUser(fresh);
        setUser(fresh);
        setStatus('authenticated');
      } catch (err) {
        if (cancelled) return;
        if (err instanceof UnauthorizedError) {
          await clearToken();
          setUser(null);
          setStatus('unauthenticated');
        } else if (!cached) {
          setStatus('unauthenticated');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleLogout() {
    try {
      await sendMessage({ type: 'auth:logout' });
    } catch {
      /* still clear local */
    }
    await clearToken();
    await storage.remove('voltUser');
    setUser(null);
    setStatus('unauthenticated');
  }

  function onUserUpdated(next: User) {
    setUser(next);
    void setCachedUser(next);
  }

  useEffect(() => {
    if (!nav.some((item) => item.id === activeId)) {
      navigate('account');
    }
  }, [activeId, nav]);

  const sectionContent = useMemo<ReactNode>(() => {
    if (!user) return null;
    switch (activeId) {
      case 'account':
        return <AccountSection user={user} />;
      case 'store':
        return <StoreSection user={user} onUserUpdated={onUserUpdated} />;
      case 'preferences':
        return <PreferencesSection user={user} onUserUpdated={onUserUpdated} />;
      case 'provider':
        return (
          <ProviderSection
            user={user}
            onUserUpdated={onUserUpdated}
            onOpenByok={() => navigate('byok')}
          />
        );
      case 'byok':
        return <ByokSection user={user} onUserUpdated={onUserUpdated} />;
      case 'legal':
        return <LegalSection user={user} onUserUpdated={onUserUpdated} />;
      case 'advanced':
        return shouldShowAdvanced(user) ? <AdvancedSection /> : null;
      default:
        return null;
    }
  }, [user, activeId]);

  if (status === 'loading') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-volt-bg text-volt-text-dim">
        <span role="status" aria-live="polite">
          Carregando configurações…
        </span>
      </div>
    );
  }

  if (status === 'unauthenticated' || !user) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-volt-bg p-6 text-volt-text">
        <div className="w-full max-w-md rounded-volt-lg border border-volt-border bg-volt-surface p-6 shadow-volt-md">
          <Logo variant="wordmark" size={32} />
          <h1 className="mt-6 text-volt-xl font-semibold">
            Entre na Volt pra configurar
          </h1>
          <p className="mt-2 text-volt-base text-volt-text-dim">
            Você precisa estar logado pra acessar as configurações da loja, preferências e chave BYOK.
          </p>
          <div className="mt-6 flex gap-2">
            <Button variant="primary" size="md" fullWidth onClick={openPopup}>
              Abrir popup pra entrar
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <Shell
      nav={nav}
      activeId={activeId}
      onSelect={navigate}
      userEmail={user.email}
      onLogout={handleLogout}
    >
      {sectionContent}
    </Shell>
  );
}
