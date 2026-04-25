/**
 * Exemplo de uso do volt-idp-client no app.voltbr.com.
 * Cole onde fizer sentido na sua estrutura de auth (App Router OU Pages Router).
 *
 * Estratégia recomendada — "captura no momento do login" (invisível pro user):
 *
 *   1. User submete email+senha (UI atual do app.voltbr.com — sem mudança)
 *   2. Backend valida contra Supabase/DB local (caminho atual)
 *   3. Se OK: em PARALELO faz voltIdp.migrate() — re-hasha senha no IDP
 *   4. Após N dias (>95% dos users logaram pelo menos uma vez):
 *      flip uma feature flag e os logins novos vão direto pro voltIdp.loginBridge,
 *      deletando dependência do Supabase
 */

import { voltIdp } from './volt-idp-client';

// =============================================================================
// CASO 1 — Login com migration paralela (RECOMENDADO durante transição)
// =============================================================================
// app/api/auth/sign-in/route.ts  (App Router)

export async function loginWithMigration(input: {
  email: string;
  password: string;
}): Promise<{ ok: true; user: any } | { ok: false; error: string }> {
  // ---- 1) Caminho LEGACY: validar contra Supabase / DB principal
  const localResult = await yourExistingSupabaseLogin(input.email, input.password);
  if (!localResult.ok) {
    return { ok: false, error: 'invalid_credentials' };
  }

  // ---- 2) Em paralelo: migrar/sync com IDP. Fire-and-forget.
  //         Se falhar, não bloqueia o login (usuário não vê nada).
  void voltIdp
    .migrate({
      email: input.email,
      password: input.password, // texto puro — re-hashado com bcrypt no IDP
      storeName: localResult.user.storeName ?? 'Loja Volt',
      externalId: localResult.user.id, // pra correlação futura
    })
    .catch((err) => {
      // Logar pra observability, NÃO falhar o login.
      console.error('[volt-idp] migrate failed (non-fatal):', err);
    });

  // ---- 3) Setar cookie/session do app.voltbr.com como sempre
  return { ok: true, user: localResult.user };
}

// =============================================================================
// CASO 2 — Login DEPOIS da migração consolidada (cutover final)
// =============================================================================
// Substituir o handler do CASO 1 por este quando estiver confiante:

export async function loginViaIdpOnly(input: {
  email: string;
  password: string;
}): Promise<{ ok: true; user: any; accessToken: string } | { ok: false; error: string }> {
  const result = await voltIdp.loginBridge({
    email: input.email,
    password: input.password,
  });
  if (!result.ok) {
    return { ok: false, error: result.error };
  }
  // accessToken pode ser usado pra chamar a extensão / outros serviços Volt
  // ou pra setar cookie de sessão do app.voltbr.com
  return { ok: true, user: result.user, accessToken: result.accessToken };
}

// =============================================================================
// CASO 3 — Middleware Next.js validando sessão IDP em rotas server
// =============================================================================
// middleware.ts — checa cookie 'volt_access' contra IDP /oauth/userinfo

export async function authMiddleware(req: Request) {
  const cookie = req.headers.get('cookie') ?? '';
  const match = /volt_access=([^;]+)/.exec(cookie);
  if (!match) {
    return Response.redirect(new URL('/login', req.url));
  }
  const accessToken = match[1];
  const user = await voltIdp.userinfo(accessToken);
  if (!user) {
    return Response.redirect(new URL('/login', req.url));
  }
  // OK — anexa user no contexto via header pra route handler usar
  const headers = new Headers(req.headers);
  headers.set('x-volt-user-id', user.sub);
  headers.set('x-volt-user-email', user.email);
  return new Response(null, { status: 200, headers });
}

// =============================================================================
// Stub do seu login Supabase atual — substituir pelo real
// =============================================================================
async function yourExistingSupabaseLogin(_email: string, _password: string) {
  // Aqui seria seu código atual:
  //   const { data, error } = await supabase.auth.signInWithPassword({ email, password })
  //   if (error) return { ok: false }
  //   return { ok: true, user: { id: data.user.id, storeName: data.user.user_metadata?.storeName } }
  return { ok: true, user: { id: 'placeholder', storeName: 'Loja Test' } };
}
