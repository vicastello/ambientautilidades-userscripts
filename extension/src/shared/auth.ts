/**
 * Volt — Auth helpers over chrome.storage.local.
 */

import { storage } from './storage';
import type { User } from './types';

export async function getToken(): Promise<string | null> {
  const t = await storage.get('voltAuthToken');
  return t ?? null;
}

export async function setToken(token: string): Promise<void> {
  await storage.set('voltAuthToken', token);
}

export async function getRefreshToken(): Promise<string | null> {
  const t = await storage.get('voltRefreshToken');
  return t ?? null;
}

export async function setRefreshToken(token: string): Promise<void> {
  await storage.set('voltRefreshToken', token);
}

/**
 * Persiste o par de tokens depois de signup/login/refresh.
 * `refreshToken` é opcional pra compatibilidade com o stub legado
 * que não emite refresh.
 */
export async function setAuthTokens(tokens: {
  token: string;
  refreshToken?: string;
}): Promise<void> {
  await storage.set('voltAuthToken', tokens.token);
  if (tokens.refreshToken) {
    await storage.set('voltRefreshToken', tokens.refreshToken);
  }
}

export async function clearToken(): Promise<void> {
  await storage.remove(['voltAuthToken', 'voltRefreshToken', 'voltUser']);
}

export async function isAuthenticated(): Promise<boolean> {
  const token = await getToken();
  return Boolean(token && token.length > 0);
}

export async function getCachedUser(): Promise<User | null> {
  return (await storage.get('voltUser')) ?? null;
}

export async function setCachedUser(user: User): Promise<void> {
  await storage.set('voltUser', user);
}
