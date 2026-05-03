import { Router, type Response } from 'express';
import { z } from 'zod';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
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
import {
  buildResponseMemoryMessages,
  inferSuggestionContextFromMessages,
  loadRelevantResponseMemories,
  shouldReuseContextualExample,
} from '../lib/responseMemory.js';
import { requireAuth, type AuthedRequest } from '../middleware/auth.js';
import { chatLimiter } from '../middleware/rateLimit.js';
import { validateBody } from '../middleware/validate.js';
import { parsePreferences } from '../types.js';
import { env } from '../env.js';

const router = Router();

const suggestionContextSchema = z
  .object({
    version: z.literal(1).optional(),
    source: z.string().max(80).optional(),
    conversationKey: z.string().max(1000).optional(),
    tone: z.string().max(40).optional(),
    length: z.string().max(40).optional(),
    useEmojis: z.boolean().optional(),
    customInstruction: z.string().max(500).nullable().optional(),
    intent: z.string().max(80).optional(),
    selectedStance: z.string().max(120).optional(),
    messages: z
      .array(
        z.object({
          role: z.enum(['user', 'assistant', 'system']).optional(),
          content: z.string().min(1).max(1000).optional(),
        }),
      )
      .max(10)
      .optional(),
    product: z
      .object({
        title: z.string().max(240).optional(),
        desc: z.string().max(320).optional(),
      })
      .nullable()
      .optional(),
    order: z
      .object({
        status: z.string().max(80).optional(),
        item: z
          .object({
            title: z.string().max(240).optional(),
            variant: z.string().max(120).optional(),
            sku: z.string().max(80).optional(),
            quantity: z.number().int().positive().optional(),
            price: z.string().max(60).optional(),
          })
          .optional(),
        facts: z.array(z.string().max(220)).max(12).optional(),
      })
      .nullable()
      .optional(),
  })
  .nullable()
  .optional();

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
  suggestionContext: suggestionContextSchema,
});

/**
 * /chat/suggest body — same shape as /completions but optimized for the
 * batch-suggestions hot path. We accept anything the schema accepts, but
 * the route SKIPS:
 *   - history/few-shot DB SELECTs (client already sends the convo turns)
 *   - synchronous DB writes for user messages (they're scraped from Shopee,
 *     not the seller's input — persisting them is wasteful + duplicates rows)
 *   - synchronous credit deduction (deferred to fire-and-forget)
 * That trims ~150-400ms of serial DB latency from the critical path.
 */
const suggestSchema = chatSchema;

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
    `Você atende clientes da loja "${opts.storeName}" na Shopee como uma pessoa real: acolhedora, próxima e eficiente.`,
    `Use tom "${opts.tone}", comprimento "${opts.length}" (alvo ~${targetWords} palavras),`,
    `fidelidade ${opts.fidelity.toFixed(2)} (0=mais criativo, 1=mais fiel ao histórico).`,
    'NÃO invente políticas da loja. NÃO prometa prazos.',
    'NÃO confirme estoque, disponibilidade, link, desconto, reembolso, prazo, medida ou solução técnica se isso não aparecer no contexto visível.',
    'Responda em português do Brasil, com naturalidade de chat. Seja claro e objetivo, mas nunca seco ou robótico.',
    'Toda resposta boa deve ter escuta ativa, contexto específico e próximo passo claro. Evite responder só com uma pergunta isolada.',
    'Em reclamações, reconheça o problema específico, peça desculpas quando couber e mostre cuidado antes do caminho de solução. Nunca use "agradecemos seu feedback" para cliente frustrado.',
    'Se houver rascunho do vendedor, use como base factual e aprimore de verdade: reescreva com mais empatia, clareza e proximidade; não copie a estrutura se ela estiver dura ou robótica.',
    'Quando houver produto, pedido ou dúvida visível, personalize a resposta citando esse contexto em linguagem curta e natural.',
    'Se faltar informação operacional, diga que vai verificar ou peça apenas o dado realmente ausente.',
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

async function loadSuggestionTraining(userId: string): Promise<Message[]> {
  return db
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.userId, userId),
        eq(messages.role, 'assistant'),
        inArray(messages.feedbackAction, ['accepted', 'edited', 'rejected']),
      ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(10);
}

function exampleAssistantText(row: Message): string {
  if (row.feedbackAction === 'edited' && row.finalText) return row.finalText;
  return row.content;
}

function buildSuggestionTrainingMessages(
  rows: Message[],
  context: ReturnType<typeof inferSuggestionContextFromMessages>,
): ChatMessage[] {
  const hasSellerDraft = !!context?.customInstruction?.trim();
  const contextualRows = rows.filter((row) =>
    shouldReuseContextualExample({
      sourceMetadata: row.metadataJson,
      targetContext: context,
    }),
  );

  const approved = contextualRows
    .filter((row) => row.feedbackAction === 'accepted' || row.feedbackAction === 'edited')
    .slice(0, 3)
    .map(exampleAssistantText)
    .filter(Boolean);
  const rejectedReasons = new Set(
    contextualRows
      .filter((row) => row.feedbackAction === 'rejected')
      .map((row) => row.model?.replace(/^volt-suggestion-feedback:/, '') ?? '')
      .filter(Boolean),
  );
  const rules: string[] = [];
  if (rejectedReasons.has('ignored_order_context')) {
    rules.push(
      'O vendedor marcou sugestões anteriores como ruins por ignorarem dados visíveis do pedido. Use cor, variação, quantidade, SKU e status quando aparecerem no contexto; não peça para confirmar dado já visível.',
    );
  }
  if (rejectedReasons.has('asked_unnecessary_confirmation')) {
    rules.push(
      'O vendedor marcou sugestões anteriores como ruins por pedirem confirmação desnecessária. Antes de pedir confirmação, verifique se o comprador ou o pedido já deram essa informação.',
    );
  }
  if (rejectedReasons.has('bad_response')) {
    rules.push(
      'O vendedor rejeitou sugestões genéricas. Prefira respostas específicas, curtas e diretamente conectadas à pergunta do comprador.',
    );
  }
  if (!hasSellerDraft && approved.length > 0) {
    rules.push(
      `Exemplos recentes aprovados pelo vendedor para imitar em tom e objetividade:\n${approved
        .map((text, index) => `${index + 1}. ${text.slice(0, 500)}`)
        .join('\n')}`,
    );
  }
  if (hasSellerDraft) {
    rules.push(
      'Há um rascunho manual do vendedor nesta geração. Use aprendizados anteriores apenas como preferência de tom; não copie conteúdo, produto, peça, política, link ou solução de exemplos anteriores.',
    );
  }

  if (rules.length === 0) return [];
  return [
    {
      role: 'system',
      content: [
        'PREFERÊNCIAS APRENDIDAS DESTE VENDEDOR:',
        'Use estas preferências como instruções de estilo e qualidade; não trate como fala do comprador.',
        rules.join('\n'),
      ].join('\n'),
    },
  ];
}

function compactContextText(value: string | null | undefined, max = 240): string {
  return (value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function buildSuggestionVisibleContextMessages(
  context: ReturnType<typeof inferSuggestionContextFromMessages>,
): ChatMessage[] {
  if (!context) return [];

  const lines: string[] = [
    'CONTEXTO VISÍVEL DA CONVERSA SHOPEE:',
    'Use estes dados como fatos. Não peça confirmação de dado que já aparece aqui.',
  ];

  const intent = compactContextText(context.intent, 80);
  const productTitle = compactContextText(context.product?.title, 240);
  const productDesc = compactContextText(context.product?.desc, 320);
  const orderStatus = compactContextText(context.order?.status, 80);
  const orderItem = context.order?.item;
  const orderTitle = compactContextText(orderItem?.title, 240);
  const orderVariant = compactContextText(orderItem?.variant, 120);
  const orderSku = compactContextText(orderItem?.sku, 80);
  const orderPrice = compactContextText(orderItem?.price, 60);
  const orderFacts = (context.order?.facts ?? [])
    .map((fact) => compactContextText(fact, 220))
    .filter(Boolean)
    .slice(0, 12);

  if (intent) lines.push(`Intent detectado: ${intent}`);
  if (productTitle) lines.push(`Produto ativo/visível: ${productTitle}`);
  if (productDesc) lines.push(`Descrição visível do produto: ${productDesc}`);
  if (orderStatus) lines.push(`Status visível do pedido: ${orderStatus}`);
  if (orderTitle) lines.push(`Produto comprado/visível no pedido: ${orderTitle}`);
  if (orderVariant) lines.push(`Variação/cor visível: ${orderVariant}`);
  if (orderSku) lines.push(`SKU visível: ${orderSku}`);
  if (typeof orderItem?.quantity === 'number') lines.push(`Quantidade visível: ${orderItem.quantity}`);
  if (orderPrice) lines.push(`Preço visível: ${orderPrice}`);
  if (orderFacts.length) lines.push(`Fatos visíveis do pedido: ${orderFacts.join(' | ')}`);

  if (context.messages?.length) {
    const recent = context.messages
      .slice(-6)
      .map((message) => {
        const label = message.role === 'assistant' ? 'Atendente' : 'Comprador';
        return `${label}: ${compactContextText(message.content, 260)}`;
      })
      .filter(Boolean)
      .join('\n');
    if (recent) lines.push(`Histórico recente visível:\n${recent}`);
  }

  lines.push(
    'Regras factuais: não invente estoque, disponibilidade, prazo, link, cupom, política, medida, garantia ou decisão de reembolso. Se faltar dado, responda com o próximo passo seguro: verificar internamente, orientar pelo app/Shopee quando for logística, ou pedir somente a informação ausente.',
  );

  return [
    {
      role: 'system',
      content: lines.join('\n'),
    },
  ];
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
const SUGGEST_PROVIDER_TIMEOUT_MS = 25_000;
const SUGGEST_MAX_OUTPUT_TOKENS = 2_400;
const SUGGEST_RETRY_MAX_OUTPUT_TOKENS = 3_200;

function defaultModelForProvider(providerId: ProviderId): string {
  if (providerId === 'anthropic') return ANTHROPIC_DEFAULT_MODEL;
  return env.VOLT_OPENAI_MODEL || OPENAI_DEFAULT_MODEL;
}

function decrementCreditsSql(amount: number) {
  return sql<number>`greatest(0, ${users.credits} - ${amount})`;
}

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

    const defaultModel = defaultModelForProvider(providerId);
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
      const [updatedUser] = await db
        .update(users)
        .set({ credits: decrementCreditsSql(creditsUsed), updatedAt: new Date() })
        .where(eq(users.id, user.id))
        .returning({ credits: users.credits });
      creditsRemaining = updatedUser?.credits ?? Math.max(0, user.credits - creditsUsed);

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

// =============================================================================
// /chat/suggest — fast path for the 3-stance batch suggestions
// =============================================================================
//
// Optimizations vs /chat/completions:
//   1. Single user SELECT in PARALLEL with the (synchronous) prompt assembly
//      — saves ~50-150ms on cold serverless invocations.
//   2. NO loadHistory DB read. The extension
//      already sends the conversation turns it scraped from the Shopee DOM
//      in `body.messages`; re-fetching them from our DB just duplicates
//      data and adds a round-trip.
//      We do load a tiny recent feedback sample so seller training can affect
//      suggestions without fine-tuning.
//   3. NO writes for user-side messages (they originate from the buyer in
//      Shopee — they get persisted only when the seller ACCEPTS a suggestion
//      via the existing conversations/feedback flow). Skipping the
//      transaction here removes 100-300ms of post-OpenAI latency.
//   4. Credits debit + assistant-row insert run AFTER the response is
//      flushed (fire-and-forget). Client sees a response as soon as OpenAI
//      finishes generating; bookkeeping happens in the next tick.
//   5. OpenAI call uses `response_format: json_object`, low reasoning effort,
//      and a bounded `max_completion_tokens` budget so GPT-5 leaves room for
//      visible JSON instead of spending the whole cap on reasoning.
//
// Net target: ~1.0-1.8s end-to-end on warm serverless (down from 3-5s).
router.post(
  '/suggest',
  requireAuth,
  chatLimiter,
  validateBody(suggestSchema),
  async (req: AuthedRequest, res: Response) => {
    const body = req.body as z.infer<typeof suggestSchema>;
    const startedAt = Date.now();

    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.id, req.user!.id))
      .limit(1);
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

    const defaultModel = defaultModelForProvider(providerId);
    const model = modelOverride ?? defaultModel;

    if (!usedByok && !isModelAllowedForPlan(user.plan, model)) {
      res.status(403).json({
        error: 'model_not_allowed_for_plan',
        detail: `O modelo "${model}" (tier ${tierForModel(model)}) não está disponível no plano ${user.plan}.`,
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

    // Trust the client's conversation turns wholesale — we explicitly do NOT
    // load DB history here (see optimization #2 above).
    const incoming: ChatMessage[] = body.messages.map((m) => ({
      role: m.role,
      content: m.content,
    }));
    const suggestionContext =
      body.suggestionContext ?? inferSuggestionContextFromMessages(incoming);
    const [trainingRows, responseMemories] = await Promise.all([
      loadSuggestionTraining(user.id),
      loadRelevantResponseMemories({ userId: user.id, context: suggestionContext }),
    ]);
    const contextualMemoryMessages = buildResponseMemoryMessages(responseMemories);
    const trainingMessages = buildSuggestionTrainingMessages(trainingRows, suggestionContext);
    const visibleContextMessages = buildSuggestionVisibleContextMessages(suggestionContext);

    const assembled: ChatMessage[] = [
      { role: 'system', content: systemPrompt },
      ...visibleContextMessages,
      ...contextualMemoryMessages,
      ...trainingMessages,
      ...incoming,
    ];

    let providerRes: ProviderResponse;
    try {
      // Fast-path provider call: cap output tokens, force JSON mode for OpenAI
      // (the buildBatchPromptMessages prompt already asks for JSON anyway).
      if (providerId === 'openai') {
        const signal =
          typeof AbortSignal.timeout === 'function'
            ? AbortSignal.timeout(SUGGEST_PROVIDER_TIMEOUT_MS)
            : undefined;
        providerRes = await callOpenAI({
          apiKey,
          model,
          messages: assembled,
          maxOutputTokens: SUGGEST_MAX_OUTPUT_TOKENS,
          jsonMode: true,
          reasoningEffort: 'low',
          signal,
        });
        if (!providerRes.content.trim()) {
          logger.warn(
            {
              model: providerRes.model,
              finishReason: providerRes.finishReason,
              usage: providerRes.usage,
            },
            'suggest: OpenAI returned empty content; retrying with larger output budget',
          );
          providerRes = await callOpenAI({
            apiKey,
            model,
            messages: assembled,
            maxOutputTokens: SUGGEST_RETRY_MAX_OUTPUT_TOKENS,
            jsonMode: true,
            reasoningEffort: 'low',
            signal,
          });
        }
      } else {
        providerRes = await callAnthropic({ apiKey, model, messages: assembled });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'erro no provedor';
      const status = (err as { status?: number }).status;
      res.status(status && status >= 400 && status < 600 ? status : 400).json({
        error: 'provider_error',
        detail: message,
      });
      return;
    }

    if (!providerRes.content.trim()) {
      logger.error(
        {
          model: providerRes.model,
          finishReason: providerRes.finishReason,
          usage: providerRes.usage,
        },
        'suggest: provider returned empty content after retry',
      );
      res.status(502).json({
        error: 'provider_empty_response',
        detail: 'A IA retornou uma resposta vazia. Tente gerar novamente.',
      });
      return;
    }

    // Compute credits NOW (cheap, in-memory) so the client gets the right
    // number, but don't await the DB write below.
    let creditsUsed = 0;
    let creditsRemaining = user.credits;
    if (!usedByok) {
      creditsUsed = calculateCreditCost(providerId, providerRes.usage, providerRes.model);
      creditsRemaining = Math.max(0, user.credits - creditsUsed);
    }

    // We mint a synthetic id for the assistant batch — the suggestion isn't
    // persisted as a row (the seller hasn't sent it yet). When the seller
    // accepts/edits via /conversations/:buyerId/feedback we'll create the
    // real row there.
    const transientId = `sugg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

    res.json({
      id: transientId,
      content: providerRes.content,
      model: providerRes.model,
      creditsUsed,
      creditsRemaining,
      usedByok,
      latencyMs: Date.now() - startedAt,
    });

    // ------ POST-RESPONSE bookkeeping (fire-and-forget) -------------------
    // Vercel keeps the function alive briefly after res.end() — long enough
    // for a single UPDATE. If it doesn't, we lose at most one debit, which
    // is acceptable for the 3-5s -> ~1s latency win.
    if (!usedByok && creditsUsed > 0) {
      void db
        .update(users)
        .set({ credits: decrementCreditsSql(creditsUsed), updatedAt: new Date() })
        .where(eq(users.id, user.id))
        .catch((err) => logger.warn({ err }, 'suggest: deferred credit debit failed'));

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
  },
);

export { router as chatRouter };
