import { Router, type Response } from 'express';
import { z } from 'zod';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { messages, users, type Message, type User } from '../db/schema.js';
import { calculateCreditCost, type ProviderId } from '../lib/credits.js';
import {
  allowedModelsForPlan,
  creditsForPlan,
  isModelAllowedForPlan,
  tierForModel,
  type PlanId,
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
import { sendEmail } from '../lib/email/resend.js';
import { logger } from '../lib/logger.js';
import { requireAuth, type AuthedRequest } from '../middleware/auth.js';
import { chatLimiter } from '../middleware/rateLimit.js';
import { validateBody } from '../middleware/validate.js';
import { parsePreferences } from '../types.js';
import { env } from '../env.js';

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

async function loadHistory(userId: string, buyerId: string): Promise<Message[]> {
  const rows = await db
    .select()
    .from(messages)
    .where(and(eq(messages.userId, userId), eq(messages.buyerId, buyerId)))
    .orderBy(desc(messages.createdAt))
    .limit(20);
  return rows.reverse();
}

async function loadFewShotExamples(userId: string, buyerId: string): Promise<Message[]> {
  return db
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.userId, userId),
        eq(messages.buyerId, buyerId),
        eq(messages.role, 'assistant'),
        inArray(messages.feedbackAction, ['accepted', 'edited']),
      ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(5);
}

function exampleAssistantText(row: Message): string {
  if (row.feedbackAction === 'edited' && row.finalText) return row.finalText;
  return row.content;
}

function resolveByokKey(user: User): string | null {
  if (!user.byokKeyEncrypted || !user.byokKeyIv) return null;
  try {
    return decrypt({ ciphertext: user.byokKeyEncrypted, iv: user.byokKeyIv });
  } catch {
    return null;
  }
}

async function callProvider(
  provider: ProviderId,
  apiKey: string,
  model: string | undefined,
  msgs: ChatMessage[],
): Promise<ProviderResponse> {
  if (provider === 'anthropic') return callAnthropic({ apiKey, model, messages: msgs });
  return callOpenAI({ apiKey, model, messages: msgs });
}

const LOW_CREDITS_RATIO = 0.1;

router.post(
  '/completions',
  requireAuth,
  chatLimiter,
  validateBody(chatSchema),
  async (req: AuthedRequest, res: Response) => {
    const body = req.body as z.infer<typeof chatSchema>;

    const [user] = await db.select().from(users).where(eq(users.id, req.user!.id)).limit(1);
    if (!user) {
      res.status(404).json({ error: 'user_not_found', detail: 'Usuário não encontrado.' });
      return;
    }

    const prefs = parsePreferences(user.preferences);
    const tone = body.tone ?? prefs.defaultTone;
    const length = body.length ?? prefs.defaultLength;
    const fidelity = body.fidelity ?? prefs.fidelityLevel;

    let providerId: ProviderId;
    let apiKey: string | null = null;
    let usedByok = false;
    let modelOverride = body.model;

    if (prefs.provider === 'byok' && user.byokProvider) {
      const byokKey = resolveByokKey(user);
      if (!byokKey) {
        res.status(400).json({
          error: 'byok_key_unavailable',
          detail: 'Não foi possível usar sua chave BYOK. Recadastre-a.',
        });
        return;
      }
      providerId = user.byokProvider as ProviderId;
      apiKey = byokKey;
      usedByok = true;
      if (!modelOverride && prefs.byokModel) modelOverride = prefs.byokModel;
    } else {
      // Volt mode: needs credits + a configured Volt-side key.
      if (user.credits <= 0) {
        res.status(402).json({
          error: 'insufficient_credits',
          detail: 'Você não possui créditos Volt. Configure uma chave BYOK ou faça upgrade.',
        });
        return;
      }
      providerId = 'openai';
      const voltKey = env.VOLT_OPENAI_KEY;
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

    if (!usedByok && !isModelAllowedForPlan(user.plan, model)) {
      res.status(403).json({
        error: 'model_not_allowed_for_plan',
        detail: `O modelo "${model}" (tier ${tierForModel(model)}) não está disponível no plano ${user.plan}. Faça upgrade ou escolha um modelo permitido.`,
        plan: user.plan,
        allowedTiers: allowedModelsForPlan(user.plan),
      });
      return;
    }

    const systemPrompt = buildSystemPrompt({
      storeName: user.storeName,
      tone,
      length,
      fidelity,
    });

    const [history, fewShot] = await Promise.all([
      loadHistory(user.id, body.buyerId),
      loadFewShotExamples(user.id, body.buyerId),
    ]);

    const fewShotMessages: ChatMessage[] = fewShot.flatMap((row): ChatMessage[] => [
      { role: 'user', content: '(exemplo anterior de mensagem do comprador)' },
      { role: 'assistant', content: exampleAssistantText(row) },
    ]);

    const historyMessages: ChatMessage[] = history
      .filter((row) => row.role === 'user' || row.role === 'assistant')
      .map((row) => ({
        role: row.role as 'user' | 'assistant',
        content:
          row.role === 'assistant' && row.wasEdited && row.finalText
            ? row.finalText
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

    // Persist incoming user messages + assistant reply, then deduct credits.
    // We perform the writes inside a transaction so partial state can't leak.
    const assistantMessageId = await db.transaction(async (tx) => {
      for (const m of incoming) {
        if (m.role !== 'user') continue;
        await tx.insert(messages).values({
          userId: user.id,
          buyerId: body.buyerId,
          role: 'user',
          content: m.content,
          model: null,
        });
      }
      const [inserted] = await tx
        .insert(messages)
        .values({
          userId: user.id,
          buyerId: body.buyerId,
          role: 'assistant',
          content: providerRes.content,
          model: providerRes.model,
        })
        .returning({ id: messages.id });
      return inserted!.id;
    });

    let creditsUsed = 0;
    let creditsRemaining = user.credits;
    if (!usedByok) {
      creditsUsed = calculateCreditCost(providerId, providerRes.usage, providerRes.model);
      creditsRemaining = Math.max(0, user.credits - creditsUsed);
      await db
        .update(users)
        .set({ credits: creditsRemaining, updatedAt: new Date() })
        .where(eq(users.id, user.id));

      // Low-credits notification — fire-and-forget. dedupe is handled by email_log
      // (24h window per template+recipient).
      const monthly = creditsForPlan(user.plan as PlanId);
      if (monthly > 0 && creditsRemaining > 0 && creditsRemaining / monthly < LOW_CREDITS_RATIO) {
        void sendEmail({
          to: user.email,
          template: 'low-credits',
          data: {
            creditsRemaining,
            plan: user.plan,
            upgradeUrl: `${env.APP_URL}/precos`,
          },
          userId: user.id,
        }).catch((err) => logger.warn({ err }, 'low-credits email failed'));
      }
    }

    res.json({
      id: assistantMessageId,
      content: providerRes.content,
      model: providerRes.model,
      creditsUsed,
      creditsRemaining,
      usedByok,
    });
  },
);

export { router as chatRouter };
