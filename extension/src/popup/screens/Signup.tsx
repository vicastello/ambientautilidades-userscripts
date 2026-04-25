/**
 * Volt — Signup screen.
 */

import { useState, type FormEvent } from 'react';
import { z } from 'zod';
import { Button } from '@/popup/components/Button';
import { Input } from '@/popup/components/Input';
import { Screen } from '@/popup/components/Screen';
import { api, ApiError, NetworkError } from '@/shared/api';
import { setAuthTokens, setCachedUser } from '@/shared/auth';
import type { User } from '@/shared/types';

const schema = z
  .object({
    storeName: z
      .string()
      .trim()
      .min(2, 'Informe o nome da sua loja (mín. 2 caracteres).')
      .max(80, 'Máximo 80 caracteres.'),
    email: z
      .string()
      .trim()
      .min(1, 'Informe seu e-mail.')
      .email('E-mail inválido.'),
    password: z.string().min(8, 'A senha deve ter ao menos 8 caracteres.'),
    confirmPassword: z.string().min(1, 'Confirme a senha.'),
  })
  .refine((v) => v.password === v.confirmPassword, {
    path: ['confirmPassword'],
    message: 'As senhas não conferem.',
  });

type FieldKey = 'storeName' | 'email' | 'password' | 'confirmPassword';
type FieldErrors = Partial<Record<FieldKey, string>>;

interface SignupProps {
  onSuccess: (user: User) => void;
  onSwitchToLogin: () => void;
}

export function Signup({ onSuccess, onSwitchToLogin }: SignupProps) {
  const [storeName, setStoreName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);

    const parsed = schema.safeParse({
      storeName,
      email,
      password,
      confirmPassword,
    });
    if (!parsed.success) {
      const next: FieldErrors = {};
      for (const issue of parsed.error.issues) {
        const k = issue.path[0] as FieldKey;
        if (k && !next[k]) next[k] = issue.message;
      }
      setErrors(next);
      return;
    }
    setErrors({});

    setSubmitting(true);
    try {
      const { token, refreshToken, user } = await api.signup(
        parsed.data.email,
        parsed.data.password,
        parsed.data.storeName
      );
      await setAuthTokens({ token, refreshToken });
      await setCachedUser(user);
      onSuccess(user);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.fields) setErrors(err.fields as FieldErrors);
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
      onBack={onSwitchToLogin}
      footer={
        <span>
          Já tem conta?{' '}
          <button
            type="button"
            onClick={onSwitchToLogin}
            className="font-medium text-volt-primary-400 hover:text-volt-primary-300"
          >
            Entrar
          </button>
        </span>
      }
    >
      <div className="mb-5">
        <h1 className="text-volt-xl font-semibold">Criar conta</h1>
        <p className="mt-1 text-[13px] text-volt-text-dim">
          Plano Free — ganhe{' '}
          <span className="font-semibold text-volt-spark-400">50 créditos</span>{' '}
          de boas-vindas no modelo gpt-5-nano.
        </p>
      </div>

      <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
        <Input
          label="Nome da loja"
          type="text"
          autoComplete="organization"
          placeholder="Ex: Minha Loja Shopee"
          value={storeName}
          onChange={(e) => setStoreName(e.currentTarget.value)}
          error={errors.storeName ?? null}
          required
          autoFocus
        />
        <Input
          label="E-mail"
          type="email"
          autoComplete="email"
          placeholder="voce@loja.com.br"
          value={email}
          onChange={(e) => setEmail(e.currentTarget.value)}
          error={errors.email ?? null}
          required
        />
        <Input
          label="Senha"
          isPassword
          autoComplete="new-password"
          placeholder="Mínimo 8 caracteres"
          value={password}
          onChange={(e) => setPassword(e.currentTarget.value)}
          error={errors.password ?? null}
          helperText={!errors.password ? 'Use letras e números.' : undefined}
          required
        />
        <Input
          label="Confirmar senha"
          isPassword
          autoComplete="new-password"
          placeholder="Digite novamente"
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.currentTarget.value)}
          error={errors.confirmPassword ?? null}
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
          Criar conta
        </Button>
      </form>
    </Screen>
  );
}
