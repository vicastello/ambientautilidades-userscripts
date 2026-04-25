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

export function parsePreferences(raw: unknown): UserPreferences {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_PREFERENCES };
  return { ...DEFAULT_PREFERENCES, ...(raw as Partial<UserPreferences>) };
}
