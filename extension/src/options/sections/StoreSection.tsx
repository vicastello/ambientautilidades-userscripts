/**
 * Volt — StoreSection.
 * Edits the visible "storeName" used in prompts. Explicit save via me:patch.
 */

import { useEffect, useState, type FormEvent } from 'react';
import { Section } from '../components/Section';
import { Button } from '@/popup/components/Button';
import { Input } from '@/popup/components/Input';
import { sendMessage } from '@/shared/messages';
import { useToast } from '../components/Toast';
import type { User } from '@/shared/types';

interface StoreSectionProps {
  user: User;
  onUserUpdated: (next: User) => void;
}

export function StoreSection({ user, onUserUpdated }: StoreSectionProps) {
  const [storeName, setStoreName] = useState(user.storeName);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const toast = useToast();

  // Resync when the underlying user changes (e.g. after refresh).
  useEffect(() => {
    setStoreName(user.storeName);
  }, [user.storeName]);

  const trimmed = storeName.trim();
  const dirty = trimmed !== user.storeName.trim();

  function validate(name: string): string | null {
    if (name.length === 0) return 'Informe o nome da loja.';
    if (name.length < 2) return 'Use pelo menos 2 caracteres.';
    if (name.length > 120) return 'Use no máximo 120 caracteres.';
    return null;
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const v = validate(trimmed);
    if (v) {
      setError(v);
      return;
    }
    setError(null);
    setSaving(true);
    const before = user.storeName;
    try {
      const updated = await sendMessage({
        type: 'me:patch',
        payload: { storeName: trimmed },
      });
      onUserUpdated(updated);
      toast.success('Loja atualizada.');
    } catch (err) {
      setStoreName(before);
      toast.error(
        err instanceof Error ? err.message : 'Falha ao salvar. Tente novamente.',
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Section
      id="loja"
      title="Loja"
      description="O nome da loja é injetado no prompt pra personalizar as respostas geradas."
      footer={
        <>
          <span
            aria-live="polite"
            className="mr-auto text-[12px] text-volt-text-dim"
          >
            {dirty ? 'Há alterações não salvas' : 'Tudo salvo'}
          </span>
          <Button
            type="submit"
            form="volt-store-form"
            variant="primary"
            loading={saving}
            disabled={saving || !dirty}
          >
            Salvar loja
          </Button>
        </>
      }
    >
      <form id="volt-store-form" onSubmit={onSubmit} noValidate className="max-w-xl">
        <Input
          label="Nome visível da loja"
          value={storeName}
          onChange={(e) => {
            setStoreName(e.currentTarget.value);
            if (error) setError(null);
          }}
          required
          minLength={2}
          maxLength={120}
          placeholder="Ex.: Castello Eletrônicos"
          error={error}
          helperText={error ? undefined : 'Como aparece pra você nas respostas geradas.'}
          autoComplete="off"
        />
      </form>
    </Section>
  );
}
