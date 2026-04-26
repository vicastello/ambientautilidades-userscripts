/**
 * Volt — Login screen.
 */

import { useState, type FormEvent } from 'react';
import { z } from 'zod';
import { Button } from '@/popup/components/Button';
import { Input } from '@/popup/components/Input';
import { Screen } from '@/popup/components/Screen';
import { api, ApiError, NetworkError } from '@/shared/api';
import { setAuthTokens, setCachedUser } from '@/shared/auth';
import { sendMessage } from '@/shared/messages';
import type { User } from '@/shared/types';

const schema = z.object({
  email: z
    .string()
    .trim()
    .min(1, 'Informe seu e-mail.')
    .email('E-mail inválido.'),
  password: z.string().min(8, 'A senha deve ter ao menos 8 caracteres.'),
});

interface LoginProps {
  onSuccess: (user: User) => void;
  onSwitchToSignup: () => void;
}

type FieldErrors = Partial<Record<'email' | 'password', string>>;

export function Login({ onSuccess, onSwitchToSignup }: LoginProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);

    const parsed = schema.safeParse({ email, password });
    if (!parsed.success) {
      const next: FieldErrors = {};
      for (const issue of parsed.error.issues) {
        const k = issue.path[0] as keyof FieldErrors;
        if (k && !next[k]) next[k] = issue.message;
      }
      setErrors(next);
      return;
    }
    setErrors({});

    setSubmitting(true);
    try {
      const { token, refreshToken, user } = await api.login(
        parsed.data.email,
        parsed.data.password,
      );
      await setAuthTokens({ token, refreshToken });
      await setCachedUser(user);
      void sendMessage({ type: 'ui:reloadShopeeTabs' }).catch(() => {
        /* best-effort: open Shopee tabs will refresh on next update/focus */
      });
      onSuccess(user);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.fields) {
          setErrors(err.fields as FieldErrors);
        }
        setFormError(err.message);
      } else if (err instanceof NetworkError) {
        setFormError(
          'Não foi possível contactar o servidor. Verifique sua conexão e tente novamente.'
        );
      } else {
        setFormError('Erro inesperado. Tente novamente.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Screen
      footer={
        <span>
          Ainda não tem conta?{' '}
          <button
            type="button"
            onClick={onSwitchToSignup}
            className="font-medium text-volt-primary-400 hover:text-volt-primary-300"
          >
            Criar conta
          </button>
        </span>
      }
    >
      <div className="mb-5">
        <h1 className="text-[22px] font-bold tracking-tight text-volt-text">Entrar</h1>
        <p className="mt-1.5 text-[13px] leading-relaxed text-volt-text-dim">
          Use o e-mail e senha da sua conta <span className="font-medium text-volt-text">Volt</span>.
        </p>
      </div>

      <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
        <Input
          label="E-mail"
          type="email"
          autoComplete="username"
          placeholder="voce@loja.com.br"
          value={email}
          onChange={(e) => setEmail(e.currentTarget.value)}
          error={errors.email ?? null}
          required
          autoFocus
        />
        <Input
          label="Senha"
          isPassword
          autoComplete="current-password"
          placeholder="••••••••"
          value={password}
          onChange={(e) => setPassword(e.currentTarget.value)}
          error={errors.password ?? null}
          required
        />

        {formError && (
          <div
            role="alert"
            className="rounded-volt-md border border-volt-danger/40 bg-volt-danger/10 px-3 py-2 text-[13px] text-volt-danger"
          >
            {formError}
          </div>
        )}

        <Button
          type="submit"
          fullWidth
          size="lg"
          loading={submitting}
          disabled={submitting}
        >
          Entrar
        </Button>
      </form>
    </Screen>
  );
}
