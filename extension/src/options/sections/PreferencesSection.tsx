/**
 * Volt — PreferencesSection.
 * Edits defaultTone / defaultLength / fidelityLevel. Explicit save via me:patch.
 */

import { useEffect, useMemo, useState } from 'react';
import { Section } from '../components/Section';
import { Button } from '@/popup/components/Button';
import { Segmented } from '../components/Segmented';
import { Slider } from '../components/Slider';
import { sendMessage } from '@/shared/messages';
import { storage } from '@/shared/storage';
import { useToast } from '../components/Toast';
import type { Length, Preferences, Tone, User } from '@/shared/types';

type AttendantGender = 'neutro' | 'masculino' | 'feminino';

const GENDER_OPTIONS: Array<{ value: AttendantGender; label: string }> = [
  { value: 'neutro', label: 'Neutro' },
  { value: 'masculino', label: 'Masculino' },
  { value: 'feminino', label: 'Feminino' },
];

interface PreferencesSectionProps {
  user: User;
  onUserUpdated: (next: User) => void;
}

const TONE_OPTIONS: Array<{ value: Tone; label: string }> = [
  { value: 'amigavel', label: 'Amigável' },
  { value: 'profissional', label: 'Profissional' },
  { value: 'formal', label: 'Formal' },
  { value: 'empolgado', label: 'Empolgado' },
  { value: 'direto', label: 'Direto' },
];

const LENGTH_OPTIONS: Array<{ value: Length; label: string }> = [
  { value: 'curto', label: 'Curto' },
  { value: 'medio', label: 'Médio' },
  { value: 'longo', label: 'Longo' },
];

const DEFAULT_PREFS: Preferences = {
  defaultTone: 'amigavel',
  defaultLength: 'medio',
  fidelityLevel: 0.7,
  provider: 'volt',
  byokProvider: null,
  byokModel: null,
};

function clampFidelity(n: number): number {
  if (Number.isNaN(n)) return 0.7;
  return Math.min(1, Math.max(0, Math.round(n * 20) / 20));
}

export function PreferencesSection({ user, onUserUpdated }: PreferencesSectionProps) {
  const saved = useMemo<Preferences>(
    () => user.preferences ?? DEFAULT_PREFS,
    [user.preferences],
  );

  const [tone, setTone] = useState<Tone>(saved.defaultTone);
  const [length, setLength] = useState<Length>(saved.defaultLength);
  const [fidelity, setFidelity] = useState<number>(
    clampFidelity(saved.fidelityLevel),
  );
  const [gender, setGender] = useState<AttendantGender>('neutro');
  const [savedGender, setSavedGender] = useState<AttendantGender>('neutro');
  const [saving, setSaving] = useState(false);
  const toast = useToast();

  // Resync when user changes (e.g. refresh or cross-section update)
  useEffect(() => {
    setTone(saved.defaultTone);
    setLength(saved.defaultLength);
    setFidelity(clampFidelity(saved.fidelityLevel));
  }, [saved.defaultTone, saved.defaultLength, saved.fidelityLevel]);

  // Load attendant gender from local storage on mount.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const stored = await storage.get('voltAttendantGender');
      if (cancelled) return;
      const g: AttendantGender =
        stored === 'masculino' || stored === 'feminino' ? stored : 'neutro';
      setGender(g);
      setSavedGender(g);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const dirty =
    tone !== saved.defaultTone ||
    length !== saved.defaultLength ||
    Math.abs(fidelity - clampFidelity(saved.fidelityLevel)) > 1e-6 ||
    gender !== savedGender;

  async function onSave() {
    setSaving(true);
    const before = {
      tone: saved.defaultTone,
      length: saved.defaultLength,
      fidelity: saved.fidelityLevel,
      gender: savedGender,
    };
    try {
      // Backend save (tone/length/fidelity)
      const updated = await sendMessage({
        type: 'me:patch',
        payload: {
          preferences: {
            defaultTone: tone,
            defaultLength: length,
            fidelityLevel: fidelity,
          },
        },
      });
      onUserUpdated(updated);
      // Local-only save (attendant gender — affects prompt construction in
      // the content script, doesn't need backend persistence).
      await storage.set('voltAttendantGender', gender);
      setSavedGender(gender);
      toast.success('Preferências salvas.');
    } catch (err) {
      setTone(before.tone);
      setLength(before.length);
      setFidelity(clampFidelity(before.fidelity));
      setGender(before.gender);
      toast.error(
        err instanceof Error ? err.message : 'Falha ao salvar preferências.',
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Section
      id="preferencias"
      title="Preferências de resposta"
      description="Define o comportamento padrão do gerador. Pode ser ajustado por mensagem na Shopee."
      footer={
        <>
          <span
            aria-live="polite"
            className="mr-auto text-[12px] text-volt-text-dim"
          >
            {dirty ? 'Há alterações não salvas' : 'Tudo salvo'}
          </span>
          <Button
            type="button"
            variant="primary"
            onClick={onSave}
            loading={saving}
            disabled={saving || !dirty}
          >
            Salvar preferências
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-6">
        <Segmented
          label="Tom padrão"
          options={TONE_OPTIONS}
          value={tone}
          onChange={setTone}
        />

        <Segmented
          label="Comprimento padrão"
          options={LENGTH_OPTIONS}
          value={length}
          onChange={setLength}
        />

        <Slider
          label="Fidelidade aos seus exemplos"
          value={fidelity}
          onChange={(n) => setFidelity(clampFidelity(n))}
          min={0}
          max={1}
          step={0.05}
          ticks={9}
          valueLabel={formatFidelity(fidelity)}
          endLabels={{ left: 'Mais criativo', right: 'Mais fiel' }}
          helperText="Quanto seguir à risca as respostas que você aprovou/editou em buyers parecidos."
        />

        <Segmented
          label="Identidade do atendente"
          options={GENDER_OPTIONS}
          value={gender}
          onChange={setGender}
        />
      </div>
    </Section>
  );
}

function formatFidelity(n: number): string {
  return `${Math.round(n * 100)}%`;
}
