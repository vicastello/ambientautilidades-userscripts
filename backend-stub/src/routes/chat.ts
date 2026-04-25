import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { db, type MessageRow, type UserRow } from '../db.js';
import { calculateCreditCost, type ProviderId } from '../lib/credits.js';
import {
  allowedModelsForPlan,
  isModelAllowedForPlan,
  tierForModel,
} from '../lib/plans.js';
import { decrypt } from '../lib/crypto.js';
import {
  ANTHROPIC_DEFAULT_MODEL,
  callAnthropic,
} from '../lib/providers/anthropic.js';
import {
  OPENAI_DEFAULT_MODEL,
  callOpenAI,
  type ChatMessage,
  type ProviderResponse,
} from '../lib/providers/openai.js';
import { requireAuth } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import {
  DEFAULT_PREFERENCES,
  type AuthedRequest,
  type UserPreferences,
} from '../types.js';

const router = Router();

const chatSchema = z.object({
  buyerId: z.string().min(1, 'buyerId é obrigatório.'),
  messages: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string().min(1),
      }),
    )
    .min(1, 'Ao menos uma mensagem é necessária.'),
  tone: z.string().min(1).optional(),
  length: z.string().min(1).optional(),
  fidelity: z.number().min(0).max(1).optional(),
  model: z.string().optional(),
});

function parsePreferences(raw: string | null): UserPreferences {
  if (!raw) return { ...DEFAULT_PREFERENCES };
  try {
    const parsed = JSON.parse(raw) as Partial<UserPreferences>;
    return { ...DEFAULT_PREFERENCES, ...parsed };
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}

function targetWordsForLength(length: string): number {
  switch (length) {
    case 'curto':
      return 40;
    case 'longo':
      return 180;
    case 'medio':
    default:
      return 90;
  }
}

function buildSystemPrompt(opts: {
  storeName: string;
  tone: string;
  length: string;
  fidelity: number;
}): string {
  const targetWords = targetWordsForLength(opts.length);
  return [
    `Você é atendente humana e eficiente da loja "${opts.storeName}" na Shopee.`,
    `Use tom "${opts.tone}", comprimento "${opts.length}" (alvo ~${targetWords} palavras),`,
    `fidelidade ${opts.fidelity.toFixed(2)} (0=mais criativo, 1=mais fiel ao histórico).`,
    'NÃO invente políticas da loja. NÃO prometa prazos.',
    'Responda em português do Brasil, claro e direto.',
  ].join(' ');
}

function loadHistory(userId: string, buyerId: string): MessageRow[] {
  const rows = db
    .prepare<[string, string], MessageRow>(
      `SELECT * FROM messages
         WHERE user_id = ? AND buyer_id = ?
         ORDER BY created_at DESC
         LIMIT 20`,
    )
    .all(userId, buyerId);
  return rows.reverse();
}

function loadFewShotExamples(userId: string, buyerId: string): MessageRow[] {
  return db
    .prepare<[string, string], MessageRow>(
      `SELECT * FROM messages
         WHERE user_id = ? AND buyer_id = ?
           AND feedback_action IN ('accepted', 'edited')
           AND role = 'assistant'
         ORDER BY created_at DESC
         LIMIT 5`,
    )
    .all(userId, buyerId);
}

function exampleAssistantText(row: MessageRow): string {
  if (row.feedback_action === 'edited' && row.final_text) {
    return row.final_text;
  }
  return row.content;
}

function loadUser(id: string): UserRow | undefined {
  return db.prepare<[string], UserRow>('SELECT * FROM users WHERE id = ?').get(id);
}

function resolveByokKey(user: UserRow): string | null {
  if (!user.byok_key_encrypted || !user.byok_key_iv) return null;
  try {
    return decrypt({
      ciphertext: user.byok_key_encrypted,
      iv: user.byok_key_iv,
    });
  } catch {
    return null;
  }
}

async function callProvider(
  provider: ProviderId,
  apiKey: string,
  model: string | undefined,
  messages: ChatMessage[],
): Promise<ProviderResponse> {
  if (provider === 'anthropic') {
    return callAnthropic({ apiKey, model, messages });
  }
  return callOpenAI({ apiKey, model, messages });
}

router.post('/completions', requireAuth, validateBody(chatSchema), async (req: AuthedRequest, res) => {
  const body = req.body as z.infer<typeof chatSchema>;
  const user = loadUser(req.user!.id);
  if (!user) {
    res.status(404).json({ error: 'user_not_found', detail: 'Usuário não encontrado.' });
    return;
  }

  const prefs = parsePreferences(user.preferences_json);
  const tone = body.tone ?? prefs.defaultTone;
  const length = body.length ?? prefs.defaultLength;
  const fidelity = body.fidelity ?? prefs.fidelityLevel;

  // Decide provider + key.
  let providerId: ProviderId;
  let apiKey: string | null = null;
  let usedByok = false;
  let modelOverride = body.model;

  if (prefs.provider === 'byok' && user.byok_provider) {
    const byokKey = resolveByokKey(user);
    if (!byokKey) {
      res.status(400).json({
        error: 'byok_key_unavailable',
        detail: 'Não foi possível usar sua chave BYOK. Recadastre-a.',
      });
      return;
    }
    providerId = user.byok_provider as ProviderId;
    apiKey = byokKey;
    usedByok = true;
    if (!modelOverride && prefs.byokModel) {
      modelOverride = prefs.byokModel;
    }
  } else {
    // Volt mode: credit check first.
    if (user.credits <= 0) {
      res.status(402).json({
        error: 'insufficient_credits',
        detail: 'Você não possui créditos Volt. Configure uma chave BYOK ou faça upgrade.',
      });
      return;
    }
    // Pick OpenAI by default for Volt-managed calls.
    providerId = 'openai';
    const voltKey = process.env.VOLT_OPENAI_KEY ?? '';
    if (!voltKey) {
      res.status(503).json({
        error: 'provider_unavailable',
        detail: 'Provedor Volt indisponível no momento.',
      });
      return;
    }
    apiKey = voltKey;
  }

  const defaultModel =
    providerId === 'anthropic' ? ANTHROPIC_DEFAULT_MODEL : OPENAI_DEFAULT_MODEL;
  const model = modelOverride ?? defaultModel;

  // Model gating por plano — só no modo Volt. BYOK não é gateado (o vendedor paga).
  if (!usedByok && !isModelAllowedForPlan(user.plan, model)) {
    res.status(403).json({
      error: 'model_not_allowed_for_plan',
      detail: `O modelo "${model}" (tier ${tierForModel(model)}) não está disponível no plano ${user.plan}. Faça upgrade ou escolha um modelo permitido.`,
      plan: user.plan,
      allowedTiers: allowedModelsForPlan(user.plan),
    });
    return;
  }

  // Build message list.
  const systemPrompt = buildSystemPrompt({
    storeName: user.store_name,
    tone,
    length,
    fidelity,
  });

  const history = loadHistory(user.id, body.buyerId);
  const fewShot = loadFewShotExamples(user.id, body.buyerId);

  const fewShotMessages: ChatMessage[] = fewShot.flatMap((row): ChatMessage[] => {
    // Synthetic user turn framing the preferred response. We don't know the
    // exact buyer prompt that preceded each example, so we use a generic
    // instruction. Good enough for few-shot steering in the stub.
    return [
      { role: 'user', content: '(exemplo anterior de mensagem do comprador)' },
      { role: 'assistant', content: exampleAssistantText(row) },
    ];
  });

  const historyMessages: ChatMessage[] = history
    .filter((row) => row.role === 'user' || row.role === 'assistant')
    .map((row) => ({
      role: row.role as 'user' | 'assistant',
      content:
        row.role === 'assistant' && row.was_edited && row.final_text
          ? row.final_text
          : row.content,
    }));

  const incoming: ChatMessage[] = body.messages.map((m) => ({
    role: m.role,
    content: m.content,
  }));

  const assembled: ChatMessage[] = [
    { role: 'system', content: systemPrompt },
    ...fewShotMessages,
    ...historyMessages,
    ...incoming,
  ];

  let providerRes: ProviderResponse;
  try {
    providerRes = await callProvider(providerId, apiKey, model, assembled);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'erro no provedor';
    const status = (err as { status?: number }).status;
    res.status(status && status >= 400 && status < 600 ? status : 400).json({
      error: 'provider_error',
      detail: message,
    });
    return;
  }

  // Persist incoming user messages + the assistant reply.
  const now = new Date().toISOString();
  const insertMsg = db.prepare(
    `INSERT INTO messages (
       id, user_id, buyer_id, role, content, model,
       was_edited, final_text, feedback_action, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, 0, NULL, NULL, ?)`,
  );

  const tx = db.transaction(() => {
    for (const m of incoming) {
      if (m.role !== 'user') continue;
      insertMsg.run(randomUUID(), user.id, body.buyerId, 'user', m.content, null, now);
    }
    const assistantId = randomUUID();
    insertMsg.run(
      assistantId,
      user.id,
      body.buyerId,
      'assistant',
      providerRes.content,
      providerRes.model,
      now,
    );
    return assistantId;
  });
  const assistantMessageId = tx();

  // Credit accounting.
  let creditsUsed = 0;
  let creditsRemaining = user.credits;
  if (!usedByok) {
    creditsUsed = calculateCreditCost(providerId, providerRes.usage, providerRes.model);
    const newBalance = Math.max(0, user.credits - creditsUsed);
    db.prepare('UPDATE users SET credits = ? WHERE id = ?').run(newBalance, user.id);
    creditsRemaining = newBalance;
  }

  res.json({
    id: assistantMessageId,
    content: providerRes.content,
    model: providerRes.model,
    creditsUsed,
    creditsRemaining,
    usedByok,
  });
});

export { router as chatRouter };
