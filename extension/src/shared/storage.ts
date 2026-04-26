/**
 * Volt — chrome.storage.local typed wrapper.
 * Usage:
 *   await storage.set('voltAuthToken', 'jwt...');
 *   const user = await storage.get('voltUser');
 */

import type { User } from './types';

export interface StorageSchema {
  voltAuthToken: string;
  voltRefreshToken: string;
  voltUser: User;
  voltApiBaseUrl: string;
  voltDismissedBanners: string[];
  voltUIState: {
    panelPosition?: { x: number; y: number };
    panelCollapsed?: boolean;
    [k: string]: unknown;
  };
  /** Attendant identity for per-store personalization (used in prompts). */
  voltAttendantGender: 'masculino' | 'feminino' | 'neutro';
  /** Last-selected tone in the inline toolbar — survives extension reload. */
  voltDefaultTone: 'amigavel' | 'profissional' | 'formal' | 'empolgado' | 'direto';
  /** Last-selected length in the inline toolbar — survives extension reload. */
  voltDefaultLength: 'curto' | 'medio' | 'longo';
  /** Allow emojis in generated responses. */
  voltUseEmojis: boolean;
}

export type StorageKey = keyof StorageSchema;

async function get<K extends StorageKey>(
  key: K
): Promise<StorageSchema[K] | undefined> {
  const result = await chrome.storage.local.get(key);
  return result[key] as StorageSchema[K] | undefined;
}

async function set<K extends StorageKey>(
  key: K,
  value: StorageSchema[K]
): Promise<void> {
  await chrome.storage.local.set({ [key]: value });
}

async function remove(key: StorageKey | StorageKey[]): Promise<void> {
  await chrome.storage.local.remove(key as string | string[]);
}

async function clear(): Promise<void> {
  await chrome.storage.local.clear();
}

export const storage = { get, set, remove, clear };
