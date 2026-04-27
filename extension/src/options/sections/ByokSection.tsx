/**
 * Volt — ByokSection.
 * Manages the seller's own API key + optional model override.
 * Key status is sourced from user.preferences.byokProvider (backend never returns the key).
 */

import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Section } from '../components/Section';
import { Button } from '@/popup/components/Button';
import { Input } from '@/popup/components/Input';
import { sendMessage } from '@/shared/messages';
import { useToast } from '../components/Toast';
import type { ByokProvider, Preferences, User } from '@/shared/types';

interface ByokSectionProps {
  user: User;
  onUserUpdated: (next: User) => void;
}

type NonNullByok = NonNullable<ByokProvider>;

const PROVIDER_LABEL: Record<NonNullByok, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
};

const DEFAULT_PREFS: Preferences = {
  defaultTone: 'amigavel',
  defaultLength: 'medio',
  fidelityLevel: 0.7,
  provider: 'volt',
  byokProvider: null,
  byokModel: null,
};

export function ByokSection({ user, onUserUpdated }: ByokSectionProps) {
  const prefs = useMemo<Preferences>(
    () => user.preferences ?? DEFAULT_PREFS,
    [user.preferences],
  );
  const toast = useToast();

  // Key form state
  const [providerDraft, setProviderDraft] = useState<NonNullByok>(
    prefs.byokProvider ?? 'openai',
  );
  const [apiKey, setApiKey] = useState('');
  const [apiKeyError, setApiKeyError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [keyPreview, setKeyPreview] = useState<string | null>(null);

  // Model override state (explicit save)
  const [modelDraft, setModelDraft] = useState<string>(prefs.byokModel ?? '');
  const [savingModel, setSavingModel] = useState(false);

  useEffect(() => {
    setProviderDraft(prefs.byokProvider ?? 'openai');
  }, [prefs.byokProvider]);

  useEffect(() => {
    setModelDraft(prefs.byokModel ?? '');
  }, [prefs.byokModel]);

  const hasKey = prefs.byokProvider != null;
  const currentProvider = prefs.byokProvider;

  const modelDirty = (modelDraft.trim() || null) !== (prefs.byokModel ?? null);

  function validateKey(provider: NonNullByok, key: string): string | null {
    const trimmed = key.trim();
    if (trimmed.length === 0) return 'Cole a chave de API.';
    if (trimmed.length < 16) return 'Chave muito curta. Verifique o valor.';
    if (provider === 'openai' && !/^sk-/i.test(trimmed)) {
      return 'Chaves OpenAI começam com "sk-".';
    }
    if (provider === 'anthropic' && !/^sk-ant-/i.test(trimmed)) {
      return 'Chaves Anthropic começam com "sk-ant-".';
    }
    return null;
  }

  async function onSubmitKey(e: FormEvent) {
    e.preventDefault();
    const v = validateKey(providerDraft, apiKey);
    if (v) {
      setApiKeyError(v);
      return;
    }
    setApiKeyError(null);
    setSaving(true);
    try {
      const info = await sendMessage({
        type: 'me:putByokKey',
        payload: { provider: providerDraft, apiKey: apiKey.trim() },
      });
      setKeyPreview(info.keyPreview);
      setApiKey('');
      // Persist byokProvider in preferences so the user state reflects it.
      const updated = await sendMessage({
        type: 'me:patch',
        payload: { preferences: { byokProvider: providerDraft } },
      });
      onUserUpdated(updated);
      toast.success('Chave salva com segurança.');
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : 'Falha ao salvar a chave. Tente novamente.',
      );
    } finally {
      setSaving(false);
    }
  }

  async function onRemoveKey() {
    if (!hasKey) return;
    setRemoving(true);
    try {
      await sendMessage({ type: 'me:deleteByokKey' });
      setKeyPreview(null);
      const updated = await sendMessage({
        type: 'me:patch',
        payload: { preferences: { byokProvider: null, byokModel: null } },
      });
      onUserUpdated(updated);
      setConfirmRemove(false);
      setModelDraft('');
      toast.success('Chave removida.');
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Falha ao remover a chave.',
      );
    } finally {
      setRemoving(false);
    }
  }

  async function onSaveModel() {
    if (!modelDirty) return;
    setSavingModel(true);
    const nextModel = modelDraft.trim() ? modelDraft.trim() : null;
    try {
      const updated = await sendMessage({
        type: 'me:patch',
        payload: { preferences: { byokModel: nextModel } },
      });
      onUserUpdated(updated);
      toast.success('Modelo preferido atualizado.');
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Falha ao salvar o modelo.',
      );
    } finally {
      setSavingModel(false);
    }
  }

  return (
    <Section
      id="byok"
      title="Chave própria (BYOK)"
      description="Use sua conta OpenAI ou Anthropic. A cobrança vai direto no seu provedor, sem consumir créditos Volt."
    >
      {/* Status card */}
      <div
        className="flex flex-col gap-2 rounded-volt-md border border-volt-border bg-volt-neutral-900/40 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
        aria-live="polite"
      >
        <div className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className={
              'inline-block h-2 w-2 rounded-volt-full ' +
              (hasKey ? 'bg-volt-success' : 'bg-volt-neutral-500')
            }
          />
          {hasKey && currentProvider ? (
            <p className="text-[13px] text-volt-text">
              Chave{' '}
              <span className="font-semibold">
                {PROVIDER_LABEL[currentProvider]}
              </span>{' '}
              registrada
              {keyPreview && (
                <>
                  {' '}· termina em{' '}
                  <code className="rounded-volt-sm bg-volt-neutral-800 px-1.5 py-0.5 text-[12px] text-volt-neutral-200">
                    •••{keyPreview.slice(-4)}
                  </code>
                </>
              )}
            </p>
          ) : (
            <p className="text-[13px] text-volt-text-dim">
              Nenhuma chave registrada.
            </p>
          )}
        </div>
        {hasKey && !confirmRemove && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setConfirmRemove(true)}
          >
            Remover chave
          </Button>
        )}
        {hasKey && confirmRemove && (
          <div className="flex items-center gap-2">
            <span className="text-[12px] text-volt-text-dim">
              Confirmar remoção?
            </span>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setConfirmRemove(false)}
              disabled={removing}
            >
              Cancelar
            </Button>
            <Button
              variant="danger"
              size="sm"
              onClick={onRemoveKey}
              loading={removing}
              disabled={removing}
            >
              Remover
            </Button>
          </div>
        )}
      </div>

      {/* Add / replace key */}
      <form
        onSubmit={onSubmitKey}
        className="mt-5 flex flex-col gap-4"
        noValidate
        aria-label={hasKey ? 'Substituir chave BYOK' : 'Adicionar chave BYOK'}
      >
        <div className="grid gap-4 sm:grid-cols-[220px_1fr]">
          <ProviderSelect
            value={providerDraft}
            onChange={setProviderDraft}
            disabled={saving}
          />
          <Input
            label="Chave de API"
            isPassword
            value={apiKey}
            onChange={(e) => {
              setApiKey(e.currentTarget.value);
              if (apiKeyError) setApiKeyError(null);
            }}
            placeholder={
              providerDraft === 'openai' ? 'sk-...' : 'sk-ant-...'
            }
            autoComplete="off"
            spellCheck={false}
            error={apiKeyError}
            required
          />
        </div>

        <p className="rounded-volt-md border border-volt-border bg-volt-neutral-900/40 px-3 py-2 text-[12px] text-volt-text-dim">
          <strong className="text-volt-text">Importante:</strong> sua chave é
          criptografada no servidor Volt. Nunca é retornada pra extensão após
          o salvamento.
        </p>

        <div className="flex items-center justify-end gap-3">
          <Button
            type="submit"
            variant="primary"
            loading={saving}
            disabled={saving || apiKey.trim().length === 0}
          >
            {hasKey ? 'Substituir chave' : 'Salvar chave'}
          </Button>
        </div>
      </form>

      {/* Model override */}
      <div
        aria-hidden="true"
        className="my-6 border-t border-volt-border"
      />

      <div className="flex flex-col gap-3 sm:max-w-xl">
        <Input
          label="Modelo preferido (opcional)"
          value={modelDraft}
          onChange={(e) => setModelDraft(e.currentTarget.value)}
          placeholder={
            providerDraft === 'anthropic'
              ? 'claude-haiku-4'
              : 'gpt-5.4-mini'
          }
          autoComplete="off"
          spellCheck={false}
          helperText="Deixe em branco pra usar o modelo padrão do seu plano/provedor."
        />
        <div className="flex items-center justify-end gap-3">
          <span
            aria-live="polite"
            className="mr-auto text-[12px] text-volt-text-dim"
          >
            {modelDirty ? 'Há alterações não salvas' : 'Tudo salvo'}
          </span>
          <Button
            type="button"
            variant="secondary"
            onClick={onSaveModel}
            loading={savingModel}
            disabled={savingModel || !modelDirty}
          >
            Salvar modelo
          </Button>
        </div>
      </div>
    </Section>
  );
}

function ProviderSelect({
  value,
  onChange,
  disabled,
}: {
  value: NonNullByok;
  onChange: (v: NonNullByok) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex flex-col">
      <label
        htmlFor="volt-byok-provider"
        className="mb-[6px] text-[12px] font-medium text-volt-neutral-400"
      >
        Provedor
      </label>
      <div className="relative">
        <select
          id="volt-byok-provider"
          value={value}
          onChange={(e) => onChange(e.currentTarget.value as NonNullByok)}
          disabled={disabled}
          className="h-10 w-full appearance-none rounded-volt-md border border-volt-neutral-700 bg-volt-neutral-800 px-[14px] pr-10 text-[14px] text-volt-neutral-50 outline-none transition-colors focus:border-volt-primary-500 focus:shadow-volt-glow disabled:cursor-not-allowed disabled:opacity-50"
        >
          <option value="openai">OpenAI</option>
          <option value="anthropic">Anthropic</option>
        </select>
        <span
          aria-hidden="true"
          className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-volt-neutral-500"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </span>
      </div>
    </div>
  );
}
