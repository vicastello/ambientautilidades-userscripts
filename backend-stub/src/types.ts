import type { Request } from 'express';

export interface AuthUser {
  id: string;
  email: string;
}

export interface AuthedRequest extends Request {
  user?: AuthUser;
}

export interface UserPreferences {
  defaultTone: string;
  defaultLength: string;
  fidelityLevel: number;
  provider: 'volt' | 'byok';
  byokProvider: 'openai' | 'anthropic' | null;
  byokModel: string | null;
}

export const DEFAULT_PREFERENCES: UserPreferences = {
  defaultTone: 'amigavel',
  defaultLength: 'medio',
  fidelityLevel: 0.7,
  provider: 'volt',
  byokProvider: null,
  byokModel: null,
};
