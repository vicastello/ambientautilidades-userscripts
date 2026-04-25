/**
 * Volt — Popup App.
 *
 * Tiny view-state machine (no router):
 *   loading → login | signup | dashboard | plans
 *
 * Auth boot:
 *   1. Read cached user from chrome.storage.local
 *   2. If token exists, background will refresh user on next auth:getUser
 */

import { useEffect, useState } from 'react';
import { Screen } from './components/Screen';
import { Login } from './screens/Login';
import { Signup } from './screens/Signup';
import { Dashboard } from './screens/Dashboard';
import { Plans } from './screens/Plans';
import {
  clearToken,
  getCachedUser,
  getToken,
  setCachedUser,
} from '@/shared/auth';
import { api, UnauthorizedError } from '@/shared/api';
import { storage } from '@/shared/storage';
import type { User } from '@/shared/types';

type View = 'loading' | 'login' | 'signup' | 'dashboard' | 'plans';

export function App() {
  const [view, setView] = useState<View>('loading');
  const [user, setUser] = useState<User | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      // Read & consume the deep-link hint set by the content script
      // (e.g. "model not allowed for plan" → open Plans directly).
      let initialView: View | null = null;
      try {
        const ui = await storage.get('voltUIState');
        const hint = (ui as { popupInitialView?: string } | undefined)?.popupInitialView;
        if (hint === 'plans' || hint === 'dashboard') {
          initialView = hint;
          // Clear the hint so it's a one-shot.
          if (ui) {
            const { popupInitialView: _drop, ...rest } = ui as Record<string, unknown>;
            await storage.set(
              'voltUIState',
              rest as unknown as NonNullable<typeof ui>,
            );
          }
        }
      } catch {
        /* non-fatal */
      }

      const token = await getToken();
      if (!token) {
        if (!cancelled) setView('login');
        return;
      }

      // Hydrate from cache first (instant paint), then refresh in background.
      const cached = await getCachedUser();
      if (cached && !cancelled) {
        setUser(cached);
        setView(initialView ?? 'dashboard');
      }

      try {
        const fresh = await api.getMe();
        if (cancelled) return;
        await setCachedUser(fresh);
        setUser(fresh);
        setView(initialView ?? 'dashboard');
      } catch (err) {
        if (cancelled) return;
        if (err instanceof UnauthorizedError) {
          await clearToken();
          setUser(null);
          setView('login');
        } else {
          // Network error with no cache — force login.
          if (!cached) setView('login');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleLogout() {
    await clearToken();
    setUser(null);
    setView('login');
  }

  if (view === 'loading') {
    return (
      <Screen hideHeader>
        <div
          role="status"
          aria-live="polite"
          className="flex flex-1 items-center justify-center text-volt-text-dim"
        >
          Carregando…
        </div>
      </Screen>
    );
  }

  if (view === 'login') {
    return (
      <Login
        onSuccess={(u) => {
          setUser(u);
          setView('dashboard');
        }}
        onSwitchToSignup={() => setView('signup')}
      />
    );
  }

  if (view === 'signup') {
    return (
      <Signup
        onSuccess={(u) => {
          setUser(u);
          setView('dashboard');
        }}
        onSwitchToLogin={() => setView('login')}
      />
    );
  }

  if (view === 'plans' && user) {
    return <Plans currentPlan={user.plan} onBack={() => setView('dashboard')} />;
  }

  // dashboard
  return user ? (
    <Dashboard
      user={user}
      onLogout={handleLogout}
      onViewPlans={() => setView('plans')}
    />
  ) : (
    <Login
      onSuccess={(u) => {
        setUser(u);
        setView('dashboard');
      }}
      onSwitchToSignup={() => setView('signup')}
    />
  );
}
