/**
 * Volt — AdvancedSection.
 *
 * Para QA / dev / staging: permite sobrescrever a baseURL da API Volt
 * em runtime sem precisar reinstalar a extensão. Default vem do build
 * (.env.production / .env.staging / .env.development); o override é
 * persistido em chrome.storage.local.voltApiBaseUrl.
 *
 * Esconde-se em produção a menos que o usuário ative explicitamente
 * (avoid acidental switches por usuários comuns).
 */

import { useEffect, useMemo, useState } from 'react';
import { Section } from '../components/Section';
import { Button } from '@/popup/components/Button';
import { Input } from '@/popup/components/Input';
import { useToast } from '../components/Toast';
import { storage } from '@/shared/storage';

const PRESETS: Array<{ label: string; url: string; tag?: string }> = [
  { label: 'Produção', url: 'https://api.voltbr.com', tag: 'prod' },
  { label: 'Staging', url: 'https://api-staging.voltbr.com', tag: 'staging' },
  { label: 'Local (stub)', url: 'http://localhost:8787', tag: 'dev' },
];

const BUILD_BASE_URL =
  (import.meta.env.VITE_VOLT_API_BASE_URL as string | undefined) ??
  'http://localhost:8787';
const BUILD_ENV = (import.meta.env.VITE_VOLT_ENV as string | undefined) ?? 'development';

function isValidUrl(s: string): boolean {
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

export function AdvancedSection() {
  const [override, setOverride] = useState<string>('');
  const [loaded, setLoaded] = useState(false);
  const [draft, setDraft] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const toast = useToast();

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const v = (await storage.get('voltApiBaseUrl')) ?? '';
        if (!cancelled) {
          setOverride(v);
          setDraft(v);
        }
      } catch {
        /* ignore */
      } finally {
        if (!cancelled) setLoaded(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const effective = useMemo(
    () => override || BUILD_BASE_URL,
    [override],
  );

  async function handleSave() {
    setError(null);
    const trimmed = draft.trim().replace(/\/+$/, '');
    if (trimmed && !isValidUrl(trimmed)) {
      setError('URL inválida — use http:// ou https://');
      return;
    }
    setSaving(true);
    try {
      if (trimmed) {
        await storage.set('voltApiBaseUrl', trimmed);
        setOverride(trimmed);
        toast.success(
          'API base URL atualizada. Recarregue o painel pra aplicar.',
        );
      } else {
        await storage.remove('voltApiBaseUrl');
        setOverride('');
        toast.success('Override removido — usando o padrão do build.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao salvar.');
      toast.error('Não foi possível salvar.');
    } finally {
      setSaving(false);
    }
  }

  function applyPreset(url: string) {
    setDraft(url);
    setError(null);
  }

  function reset() {
    setDraft('');
    setError(null);
  }

  if (!loaded) {
    return (
      <Section
        id="advanced"
        title="Avançado"
        description="Configurações pra QA, dev e staging."
      >
        <p className="text-volt-text-dim">Carregando…</p>
      </Section>
    );
  }

  const dirty = (draft.trim() || '') !== (override || '');

  return (
    <Section
      id="advanced"
      title="Avançado"
      description="Apenas pra QA, dev e staging. Em produção, deixe vazio."
    >
      <div className="grid gap-4">
        <div className="rounded-volt-md border border-volt-border bg-volt-neutral-900/40 px-3 py-2 text-[12px] text-volt-text-dim">
          <span className="font-medium text-volt-neutral-200">Build atual:</span>{' '}
          <span className="font-mono">{BUILD_ENV}</span> ·{' '}
          <span className="font-mono break-all">{BUILD_BASE_URL}</span>
        </div>

        <div className="rounded-volt-md border border-volt-border bg-volt-neutral-900/40 px-3 py-2 text-[12px] text-volt-text-dim">
          <span className="font-medium text-volt-neutral-200">Em uso agora:</span>{' '}
          <span className="font-mono break-all">{effective}</span>
          {override && (
            <span className="ml-2 rounded-volt-full bg-volt-spark-500/20 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-volt-spark-400">
              override
            </span>
          )}
        </div>

        <Input
          label="Sobrescrever API base URL (opcional)"
          name="apiBaseUrl"
          type="url"
          placeholder="https://api.voltbr.com"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          error={error ?? undefined}
          helperText="Deixe vazio pra usar o padrão do build. Mude e clique Salvar."
        />

        <div className="flex flex-wrap gap-2">
          {PRESETS.map((p) => (
            <button
              key={p.url}
              type="button"
              onClick={() => applyPreset(p.url)}
              className="rounded-volt-full border border-volt-border bg-volt-surface px-3 py-1 text-[12px] font-medium text-volt-neutral-200 transition-colors hover:border-volt-primary-500 hover:text-volt-primary-200"
            >
              {p.label}
              <span className="ml-1 text-[10px] text-volt-text-dim">{p.tag}</span>
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 pt-1">
          <Button
            variant="primary"
            size="md"
            onClick={() => void handleSave()}
            disabled={!dirty || saving}
            loading={saving}
          >
            Salvar
          </Button>
          {dirty && (
            <Button variant="ghost" size="md" onClick={reset}>
              Cancelar
            </Button>
          )}
          {override && !dirty && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setDraft('');
                void handleSave();
              }}
            >
              Limpar override
            </Button>
          )}
        </div>
      </div>
    </Section>
  );
}
