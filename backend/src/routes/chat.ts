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
  type OpenAIImageInput,
  type ProviderResponse,
} from '../lib/providers/openai.js';
import { sendEmail } from '../lib/email/resend.js';
import { logger } from '../lib/logger.js';
import { normalizeSuggestRequestBody } from '../lib/chatSuggestTransport.js';
import {
  applyConversationIntelligenceToPlan,
  buildConversationIntelligenceMessages,
  deriveConversationIntelligence,
  type ConversationIntelligenceState,
} from '../lib/conversationIntelligence.js';
import {
  buildResponseMemoryMessages,
  inferSuggestionContextFromMessages,
  loadRelevantResponseMemories,
  shouldReuseContextualExample,
} from '../lib/responseMemory.js';
import {
  buildDeterministicSuggestionPayload,
  buildSuggestionRepairPrompt,
  extractRequestedStanceKeys,
  hasSevereSuggestionIssues,
  validateSuggestionPayload,
  type SuggestionValidationResult,
} from '../lib/suggestionQuality.js';
import { requireAuth, type AuthedRequest } from '../middleware/auth.js';
import { chatLimiter } from '../middleware/rateLimit.js';
import { validateBody } from '../middleware/validate.js';
import { parsePreferences } from '../types.js';
import { env } from '../env.js';

const router = Router();

const CHAT_MAX_MESSAGES = 50;
const CHAT_MAX_MESSAGE_CHARS = 12_000;
const CHAT_MAX_TOTAL_CHARS = 80_000;
const SUGGESTION_CONTEXT_MAX_MESSAGE_CHARS = 2_000;
const CHAT_MAX_MEDIA_ATTACHMENTS = 2;
const CHAT_MAX_MEDIA_DATA_URL_BYTES = 950_000;

const chatMediaAttachmentSchema = z.object({
  id: z.string().min(1).max(120),
  kind: z.enum(['image', 'video_thumbnail']),
  source: z.literal('shopee_chat'),
  url: z.string().url().max(4_000).optional(),
  dataUrl: z
    .string()
    .regex(/^data:image\/(?:jpeg|jpg|png|webp);base64,[a-z0-9+/=]+$/i)
    .max(1_350_000)
    .optional(),
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']).optional(),
  width: z.number().int().nonnegative().max(4096).optional(),
  height: z.number().int().nonnegative().max(4096).optional(),
  byteLength: z.number().int().nonnegative().max(CHAT_MAX_MEDIA_DATA_URL_BYTES).optional(),
  note: z.string().max(240).optional(),
  capturedAt: z.string().max(80),
});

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
          content: z.string().min(1).max(SUGGESTION_CONTEXT_MAX_MESSAGE_CHARS).optional(),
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
    contextSnapshot: z
      .object({
        id: z.string().max(120),
        createdAt: z.string().max(80).optional(),
        messageCount: z.number().int().nonnegative().optional(),
        buyerMessageCount: z.number().int().nonnegative().optional(),
        sellerMessageCount: z.number().int().nonnegative().optional(),
        lastMessageRole: z.enum(['user', 'assistant', 'system']).optional(),
        lastBuyerMessage: z
          .object({
            index: z.number().int().nonnegative().optional(),
            text: z.string().max(500),
            fingerprint: z.string().max(120).optional(),
            kind: z.string().max(60).optional(),
            hasImages: z.boolean().optional(),
            productTitle: z.string().max(240).optional(),
          })
          .nullable()
          .optional(),
        currentBuyerTurn: z
          .object({
            text: z.string().max(700),
            messageCount: z.number().int().nonnegative().optional(),
            lastIndex: z.number().int().nonnegative().optional(),
          })
          .optional(),
        subject: z
          .object({
            source: z
              .enum(['recent_chat_product', 'active_product', 'order_sidebar', 'none'])
              .optional(),
            title: z.string().max(240).optional(),
            confidence: z.number().min(0).max(1).optional(),
          })
          .optional(),
        sources: z
          .object({
            activeProductTitle: z.string().max(240).optional(),
            recentSubjectTitle: z.string().max(240).optional(),
            orderItemTitle: z.string().max(240).optional(),
            orderStatus: z.string().max(80).optional(),
            orderId: z.string().max(80).optional(),
          })
          .optional(),
        warnings: z.array(z.string().max(240)).max(8).optional(),
        quality: z
          .object({
            status: z.enum(['ready', 'waiting', 'unsafe']).optional(),
            score: z.number().min(0).max(1).optional(),
            blockers: z.array(z.string().max(80)).max(12).optional(),
            warnings: z.array(z.string().max(120)).max(12).optional(),
            summary: z.string().max(240).optional(),
          })
          .optional(),
      })
      .optional(),
  })
  .nullable()
  .optional();

const chatSchema = z.object({
  buyerId: z.string().min(1, 'buyerId é obrigatório.').max(160),
  clientRequestId: z
    .string()
    .min(8)
    .max(240)
    .regex(/^[a-zA-Z0-9_.:-]+$/)
    .optional(),
  idempotencyKey: z
    .string()
    .min(8)
    .max(240)
    .regex(/^[a-zA-Z0-9_.:-]+$/)
    .optional(),
  messages: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant', 'system']),
        content: z.string().min(1).max(CHAT_MAX_MESSAGE_CHARS),
      }),
    )
    .min(1, 'Ao menos uma mensagem é necessária.')
    .max(CHAT_MAX_MESSAGES, `Envie no máximo ${CHAT_MAX_MESSAGES} mensagens por chamada.`),
  tone: z.string().min(1).max(40).optional(),
  length: z.string().min(1).max(40).optional(),
  fidelity: z.number().min(0).max(1).optional(),
  model: z.string().max(160).optional(),
  mediaAttachments: z.array(chatMediaAttachmentSchema).max(CHAT_MAX_MEDIA_ATTACHMENTS).optional(),
  suggestionContext: suggestionContextSchema,
}).superRefine((value, ctx) => {
  const totalChars = value.messages.reduce(
    (sum, message) => sum + message.content.length,
    0,
  );
  if (totalChars > CHAT_MAX_TOTAL_CHARS) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['messages'],
      message: `O contexto enviado excede ${CHAT_MAX_TOTAL_CHARS} caracteres.`,
    });
  }
  for (const [index, media] of (value.mediaAttachments ?? []).entries()) {
    if (!media.url && !media.dataUrl) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['mediaAttachments', index],
        message: 'Anexo de mídia precisa ter url ou dataUrl.',
      });
    }
    if (media.dataUrl && (media.byteLength ?? 0) > CHAT_MAX_MEDIA_DATA_URL_BYTES) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['mediaAttachments', index, 'dataUrl'],
        message: 'Anexo de mídia excede o limite permitido.',
      });
    }
  }
});

/**
 * /chat/suggest body — same shape as /completions but optimized for the
 * batch-suggestions hot path. We accept anything the schema accepts, but
 * the route SKIPS:
 *   - history/few-shot DB SELECTs (client already sends the convo turns)
 *   - synchronous DB writes for user messages (they're scraped from Shopee,
 *     not the seller's input — persisting them is wasteful + duplicates rows)
 * Credit deduction is intentionally synchronous in this route now: response
 * latency increases slightly, but billing stays consistent with the UI.
 */
const suggestSchema = z.preprocess(
  (value) =>
    normalizeSuggestRequestBody(value, {
      maxMessages: CHAT_MAX_MESSAGES,
      maxMessageChars: CHAT_MAX_MESSAGE_CHARS,
      maxTotalMessageChars: CHAT_MAX_TOTAL_CHARS,
      maxContextMessageChars: SUGGESTION_CONTEXT_MAX_MESSAGE_CHARS,
    }),
  chatSchema,
);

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
    'Quando o problema for erro da loja ou do pedido preparado pela loja (item faltante, peça errada, quantidade incompleta, cor enviada/confirmada errada), peça desculpas de forma humana antes de apresentar a solução.',
    'Se houver rascunho do vendedor, use como base factual e aprimore de verdade: reescreva com mais empatia, clareza e proximidade; não copie a estrutura se ela estiver dura ou robótica.',
    'Quando houver produto, pedido ou dúvida visível, personalize a resposta citando esse contexto em linguagem curta e natural.',
    'Se faltar informação operacional, diga que vai verificar ou peça apenas o dado realmente ausente.',
  ].join(' ');
}

async function loadHistory(userId: string, buyerId: string): Promise<Message[]> {
  const rows = await db
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.userId, userId),
        eq(messages.buyerId, buyerId),
        sql`coalesce(${messages.model}, '') <> ${SUGGESTION_CACHE_MODEL}`,
      ),
    )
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
  if (row.wasEdited && row.finalText) return row.finalText;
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

type ChatMediaAttachment = z.infer<typeof chatMediaAttachmentSchema>;

function normalizeMediaAttachmentsForOpenAI(
  attachments: ChatMediaAttachment[] | undefined,
): OpenAIImageInput[] {
  const inputs: OpenAIImageInput[] = [];
  for (const attachment of attachments ?? []) {
    if (inputs.length >= CHAT_MAX_MEDIA_ATTACHMENTS) break;
    const url = attachment.dataUrl || attachment.url || '';
    if (!url) continue;
    if (!/^https?:\/\//i.test(url) && !/^data:image\//i.test(url)) continue;
    inputs.push({
      url,
      detail: 'low',
    });
  }
  return inputs;
}

function buildMediaAttachmentContextMessage(
  attachments: ChatMediaAttachment[] | undefined,
): ChatMessage | null {
  if (!attachments?.length) return null;
  const lines = attachments.slice(0, CHAT_MAX_MEDIA_ATTACHMENTS).map((attachment, index) => {
    const kind =
      attachment.kind === 'video_thumbnail'
        ? 'thumbnail/quadro de vídeo'
        : 'imagem';
    const size =
      attachment.width && attachment.height
        ? ` ${attachment.width}x${attachment.height}`
        : '';
    const transport = attachment.dataUrl ? 'dataUrl redimensionado' : 'URL da Shopee';
    return `${index + 1}. ${kind}${size}; fonte: ${transport}; observação: ${compactContextText(attachment.note, 180) || 'mídia enviada pelo comprador'}.`;
  });
  return {
    role: 'system',
    content: [
      'MÍDIA VISUAL DO COMPRADOR:',
      ...lines,
      'Quando as imagens forem enviadas ao OpenAI, use-as só para sinais objetivos e visíveis: item faltante, cor, quantidade aparente, avaria ou peça errada.',
      'Para vídeo, a entrada pode ser apenas thumbnail/quadro. Não diga que analisou áudio, movimento ou vídeo completo se isso não estiver claro.',
      'Se a imagem não for legível ou não houver detalhe suficiente, não invente: diga que recebeu a mídia e siga o relato do comprador/rascunho do vendedor.',
      'Se a mídia já foi enviada, não peça foto/vídeo de novo quando o rascunho ou o contexto já trouxer solução.',
    ].join('\n'),
  };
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
  const snapshot = context.contextSnapshot;

  if (intent) lines.push(`Intent detectado: ${intent}`);
  if (snapshot?.id) lines.push(`Snapshot da extensão: ${snapshot.id}`);
  if (snapshot?.lastBuyerMessage?.text) {
    lines.push(
      `Última mensagem real do comprador no snapshot: ${compactContextText(
        snapshot.lastBuyerMessage.text,
        500,
      )}`,
    );
  }
  if (snapshot?.currentBuyerTurn?.text) {
    lines.push(
      `Turno atual completo do comprador no snapshot: ${compactContextText(
        snapshot.currentBuyerTurn.text,
        700,
      )}`,
    );
  }
  if (snapshot?.subject?.title) {
    lines.push(
      `Assunto/produto escolhido pela extensão: ${compactContextText(
        snapshot.subject.title,
        240,
      )} (fonte: ${snapshot.subject.source ?? 'desconhecida'}, confiança: ${snapshot.subject.confidence ?? 'n/a'})`,
    );
  }
  if (snapshot?.warnings?.length) {
    lines.push(`Alertas do snapshot: ${snapshot.warnings.map((warning) => compactContextText(warning, 180)).join(' | ')}`);
  }
  if (snapshot?.quality) {
    lines.push(
      `Qualidade do snapshot: ${snapshot.quality.status ?? 'desconhecida'}; score ${snapshot.quality.score ?? 'n/a'}; ${snapshot.quality.summary ? compactContextText(snapshot.quality.summary, 200) : ''}`,
    );
    if (snapshot.quality.blockers?.length) {
      lines.push(`Bloqueios do snapshot: ${snapshot.quality.blockers.map((code) => compactContextText(code, 80)).join(' | ')}`);
    }
  }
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

async function callOpenAIWithMediaFallback(
  params: Parameters<typeof callOpenAI>[0],
  meta: { buyerId?: string; stage: string },
): Promise<ProviderResponse> {
  try {
    return await callOpenAI(params);
  } catch (err) {
    const status = (err as { status?: number }).status;
    const canRetryWithoutMedia =
      Boolean(params.imageInputs?.length) &&
      Boolean(status && [400, 413, 415, 422].includes(status));
    if (!canRetryWithoutMedia) throw err;
    logger.warn(
      {
        err,
        buyerId: meta.buyerId,
        stage: meta.stage,
        imageCount: params.imageInputs?.length,
      },
      'openai: media input rejected; retrying without visual attachments',
    );
    const { imageInputs: _imageInputs, ...withoutImages } = params;
    return callOpenAI(withoutImages);
  }
}

const LOW_CREDITS_RATIO = 0.1;
const SUGGEST_PROVIDER_TIMEOUT_MS = 25_000;
const SUGGEST_ANALYSIS_MAX_OUTPUT_TOKENS = 900;
const SUGGEST_MAX_OUTPUT_TOKENS = 2_400;
const SUGGEST_RETRY_MAX_OUTPUT_TOKENS = 3_200;

const suggestionPlanSchema = z.object({
  action: z.enum([
    'greeting',
    'thanks_close',
    'acknowledgement_close',
    'delivered_positive_close',
    'order_preference',
    'payment_followup',
    'product_question',
    'product_card_only',
    'product_usage',
    'binary_product_feature_question',
    'complaint_store_solution',
    'logistics_support',
    'missing_item_refund_followup',
    'return_or_broken_transport',
    'needs_clarification',
  ]),
  last_buyer_meaning: z.string().min(1).max(500),
  facts_to_use: z.array(z.string().min(1).max(240)).max(12).default([]),
  forbidden_topics: z.array(z.string().min(1).max(180)).max(12).default([]),
  safe_next_step: z.string().min(1).max(500),
  confidence: z.number().min(0).max(1).optional(),
});

type SuggestionPlan = z.infer<typeof suggestionPlanSchema>;

type SuggestionResponseQuality = {
  ok: boolean;
  issues: SuggestionValidationResult['issues'];
  repaired: boolean;
  deterministicFallback: boolean;
};

type SuggestResponseContractFields = {
  contractVersion: 1;
  responseMode: 'batch_json_content';
  requiresHumanReview: true;
  mediaAnalyzed: false;
  dataUsed: string[];
  sources: string[];
  limitations: string[];
  risks: unknown[];
  actionCandidates: string[];
  forbiddenClaims: string[];
};

type SuggestionGenerationMetadata = {
  kind: 'suggestion_generation';
  idempotencyKey: string;
  providerModel?: string;
  usedByok?: boolean;
  creditsUsed?: number;
  latencyMs?: number;
  createdAt?: string;
  analysisPlan?: SuggestionPlan;
  conversationIntelligence?: ConversationIntelligenceState;
  quality?: SuggestionResponseQuality;
};

const SUGGESTION_IDEMPOTENCY_TTL_MS = 10 * 60 * 1000;
const SUGGESTION_CACHE_MODEL = 'volt-suggest-cache';

function suggestResponseContractFields(): SuggestResponseContractFields {
  return {
    contractVersion: 1,
    responseMode: 'batch_json_content',
    requiresHumanReview: true,
    mediaAnalyzed: false,
    dataUsed: [
      'mensagens visíveis do chat',
      'contexto visível de produto/pedido quando disponível',
    ],
    sources: ['shopee_chat_visible_context'],
    limitations: [
      'Sugestão para revisão humana; não envia mensagem automaticamente.',
      'Não confirma estoque, prazo, link, desconto, reembolso ou análise visual sem evidência explícita.',
    ],
    risks: [],
    actionCandidates: ['read_visible_context', 'prepare_suggestion', 'insert_draft'],
    forbiddenClaims: [
      'autoenvio',
      'ação automática no marketplace',
      'confirmação de estoque sem evidência',
      'análise visual sem mediaAnalyzed=true',
    ],
  };
}

function normalizeSuggestionIdempotencyKey(value: string | null | undefined): string | null {
  const text = (value ?? '').trim();
  if (!text || text.length < 8) return null;
  if (!/^[a-zA-Z0-9_.:-]+$/.test(text)) return null;
  return text.slice(0, 240);
}

function metadataRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function readSuggestionGenerationMetadata(
  value: unknown,
): SuggestionGenerationMetadata | null {
  const record = metadataRecord(value);
  if (!record || record.kind !== 'suggestion_generation') return null;
  const idempotencyKey = normalizeSuggestionIdempotencyKey(
    typeof record.idempotencyKey === 'string' ? record.idempotencyKey : null,
  );
  if (!idempotencyKey) return null;
  return {
    kind: 'suggestion_generation',
    idempotencyKey,
    providerModel:
      typeof record.providerModel === 'string' ? record.providerModel : undefined,
    usedByok: typeof record.usedByok === 'boolean' ? record.usedByok : undefined,
    creditsUsed: typeof record.creditsUsed === 'number' ? record.creditsUsed : undefined,
    latencyMs: typeof record.latencyMs === 'number' ? record.latencyMs : undefined,
    createdAt: typeof record.createdAt === 'string' ? record.createdAt : undefined,
    analysisPlan: metadataRecord(record.analysisPlan) as SuggestionPlan | undefined,
    conversationIntelligence: metadataRecord(
      record.conversationIntelligence,
    ) as unknown as ConversationIntelligenceState | undefined,
    quality: metadataRecord(record.quality) as SuggestionResponseQuality | undefined,
  };
}

async function loadRecentSuggestionReplay(params: {
  userId: string;
  buyerId: string;
  idempotencyKey: string;
}): Promise<{
  id: string;
  content: string;
  model: string;
  usedByok: boolean;
  metadata: SuggestionGenerationMetadata;
} | null> {
  const cutoff = new Date(Date.now() - SUGGESTION_IDEMPOTENCY_TTL_MS);
  const [row] = await db
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.userId, params.userId),
        eq(messages.buyerId, params.buyerId),
        eq(messages.role, 'assistant'),
        eq(messages.model, SUGGESTION_CACHE_MODEL),
        sql`${messages.createdAt} >= ${cutoff}`,
        sql`${messages.metadataJson}->>'kind' = 'suggestion_generation'`,
        sql`${messages.metadataJson}->>'idempotencyKey' = ${params.idempotencyKey}`,
      ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(1);

  if (!row) return null;
  const metadata = readSuggestionGenerationMetadata(row.metadataJson);
  if (!metadata) return null;
  return {
    id: row.id,
    content: row.content,
    model: metadata.providerModel ?? row.model ?? SUGGESTION_CACHE_MODEL,
    usedByok: metadata.usedByok ?? false,
    metadata,
  };
}

async function persistSuggestionGeneration(params: {
  userId: string;
  buyerId: string;
  idempotencyKey: string | null;
  content: string;
  providerModel: string;
  usedByok: boolean;
  creditsUsed: number;
  latencyMs: number;
  analysisPlan?: SuggestionPlan;
  conversationIntelligence?: ConversationIntelligenceState;
  quality?: SuggestionResponseQuality;
}): Promise<string | null> {
  if (!params.idempotencyKey) return null;
  try {
    const metadata: SuggestionGenerationMetadata = {
      kind: 'suggestion_generation',
      idempotencyKey: params.idempotencyKey,
      providerModel: params.providerModel,
      usedByok: params.usedByok,
      creditsUsed: params.creditsUsed,
      latencyMs: params.latencyMs,
      createdAt: new Date().toISOString(),
      ...(params.analysisPlan ? { analysisPlan: params.analysisPlan } : {}),
      ...(params.conversationIntelligence
        ? { conversationIntelligence: params.conversationIntelligence }
        : {}),
      ...(params.quality ? { quality: params.quality } : {}),
    };
    const [inserted] = await db
      .insert(messages)
      .values({
        userId: params.userId,
        buyerId: params.buyerId,
        role: 'assistant',
        content: params.content,
        model: SUGGESTION_CACHE_MODEL,
        metadataJson: metadata,
      })
      .returning({ id: messages.id });
    return inserted?.id ?? null;
  } catch (err) {
    logger.warn(
      {
        err,
        userId: params.userId,
        buyerId: params.buyerId,
      },
      'suggest: idempotency cache insert failed',
    );
    return null;
  }
}

function defaultModelForProvider(providerId: ProviderId): string {
  if (providerId === 'anthropic') return ANTHROPIC_DEFAULT_MODEL;
  return env.VOLT_OPENAI_MODEL || OPENAI_DEFAULT_MODEL;
}

function decrementCreditsSql(amount: number) {
  return sql<number>`greatest(0, ${users.credits} - ${amount})`;
}

function shouldExposeSuggestionDebug(user: User): boolean {
  const email = (user.email ?? '').trim().toLowerCase();
  return email === 'vihcastello@gmail.com' || email === 'vitorcastello@gmail.com';
}

function providerTimeoutSignal(): AbortSignal | undefined {
  return typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(SUGGEST_PROVIDER_TIMEOUT_MS)
    : undefined;
}

function combineProviderUsage(...responses: Array<ProviderResponse | null | undefined>) {
  return responses.reduce<ProviderResponse['usage']>(
    (acc, response) => ({
      prompt_tokens: acc.prompt_tokens + (response?.usage.prompt_tokens ?? 0),
      completion_tokens: acc.completion_tokens + (response?.usage.completion_tokens ?? 0),
      total_tokens: acc.total_tokens + (response?.usage.total_tokens ?? 0),
      completion_tokens_details: {
        reasoning_tokens:
          (acc.completion_tokens_details?.reasoning_tokens ?? 0) +
          (response?.usage.completion_tokens_details?.reasoning_tokens ?? 0),
      },
    }),
    {
      prompt_tokens: 0,
      completion_tokens: 0,
      total_tokens: 0,
      completion_tokens_details: { reasoning_tokens: 0 },
    },
  );
}

function extractFirstJsonObject(raw: string): unknown {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '');
  const match = cleaned.match(/\{[\s\S]*\}/);
  if (!match) throw new Error('json_not_found');
  return JSON.parse(match[0]) as unknown;
}

function parseSuggestionPlan(raw: string): SuggestionPlan {
  return suggestionPlanSchema.parse(extractFirstJsonObject(raw));
}

function lastVisibleBuyerMessage(
  context: ReturnType<typeof inferSuggestionContextFromMessages>,
): string {
  const text = [...(context?.messages ?? [])]
    .reverse()
    .find((message) => message.role === 'user')
    ?.content?.replace(/\s+/g, ' ')
    .trim();
  return (text || 'última mensagem do comprador não identificada').slice(0, 500);
}

function isNonTypedBuyerContent(text: string): boolean {
  const compact = compactContextText(text, 800);
  return (
    /^\[produto enviado sem mensagem\]$/i.test(compact) ||
    /^\[comprador enviou\/selecionou o produto sem pergunta escrita\]$/i.test(compact) ||
    /^\[produto\]$/i.test(compact)
  );
}

function currentBuyerTurnText(
  context: ReturnType<typeof inferSuggestionContextFromMessages>,
): string {
  const fromSnapshot = compactContextText(context?.contextSnapshot?.currentBuyerTurn?.text, 700);
  if (fromSnapshot) return fromSnapshot;

  const parts: string[] = [];
  for (let i = (context?.messages ?? []).length - 1; i >= 0; i -= 1) {
    const message = context?.messages?.[i];
    if (!message) continue;
    if (message.role === 'assistant') break;
    if (message.role !== 'user') continue;
    const text = compactContextText(message.content, 500);
    if (!text || isNonTypedBuyerContent(text)) continue;
    parts.unshift(text);
  }
  return compactContextText(parts.join(' '), 700);
}

function focusBuyerMessage(
  context: ReturnType<typeof inferSuggestionContextFromMessages>,
): string {
  return currentBuyerTurnText(context) || lastVisibleBuyerMessage(context);
}

function contextCustomInstruction(
  context: ReturnType<typeof inferSuggestionContextFromMessages>,
): string {
  return (context?.customInstruction ?? '').replace(/\s+/g, ' ').trim().slice(0, 500);
}

function mentionsOpenedReturnDraft(
  context: ReturnType<typeof inferSuggestionContextFromMessages>,
): boolean {
  const draft = normalizeSupportText(contextCustomInstruction(context));
  if (!draft || !draft.includes('devolucao')) return false;
  return (
    /\b(?:ja|abriu|aberta|aberto|pedido|solicitacao|solicitou)\b.{0,100}\bdevolucao\b/.test(
      draft,
    ) ||
    /\bdevolucao\b.{0,100}\b(?:ja|abriu|aberta|aberto|pedido|solicitacao|solicitou)\b/.test(
      draft,
    )
  );
}

function supportContextText(
  context: ReturnType<typeof inferSuggestionContextFromMessages>,
): string {
  return normalizeSupportText(
    [
      context?.intent,
      context?.customInstruction,
      context?.contextSnapshot?.currentBuyerTurn?.text,
      context?.contextSnapshot?.lastBuyerMessage?.text,
      context?.product?.title,
      context?.product?.desc,
      context?.order?.status,
      context?.order?.item?.title,
      context?.order?.item?.variant,
      context?.order?.item?.sku,
      context?.order?.item?.price,
      ...(context?.order?.facts ?? []),
      ...(context?.messages ?? []).map((message) => message.content ?? ''),
    ]
      .filter(Boolean)
      .join(' '),
  );
}

function mentionsMissingItemRefundFlow(
  context: ReturnType<typeof inferSuggestionContextFromMessages>,
): boolean {
  const text = supportContextText(context);
  if (!text) return false;
  const missingItem =
    /\b(?:faltou|faltando|falta|item faltante|itens faltantes|veio faltando|recebi faltando|sem o|sem a)\b/.test(
      text,
    ) ||
    /\b(?:faltou|faltando)\b.{0,80}\b(?:vaso|prato|pratinho|peca|item|kit)\b/.test(text) ||
    /\b(?:vaso|prato|pratinho|peca|item)\b.{0,80}\b(?:faltou|faltando)\b/.test(text);
  const refundFlow =
    /\b(?:reembols|estorno|devolucao|devolver|apenas reembolso|quantia de reembolso|solucao apenas reembolso)\b/.test(
      text,
    );
  const blockedPartialRefund =
    /\b(?:nao consigo|nao permite|nao deixa|nao consegui)\b.{0,120}\b(?:selecionar|colocar|informar|escolher)?\b.{0,80}\b(?:valor|reembolso|kit)\b/.test(
      text,
    ) ||
    /\breembolso\b.{0,80}\b(?:kit|valor|parcial)\b/.test(text);
  return (missingItem && refundFlow) || (missingItem && blockedPartialRefund);
}

function draftConfirmsAvailability(
  context: ReturnType<typeof inferSuggestionContextFromMessages>,
): boolean {
  const draft = normalizeSupportText(contextCustomInstruction(context));
  if (!draft) return false;
  const availability =
    /\b(?:acabamos|acabei|ja|j[aá]|foram|foi|esta|estao|temos|chegaram|chegou|voltou|voltaram|incluimos|incluidas|incluido)\b.{0,80}\b(?:unidades?|estoque|disponivel|disponiveis|disponibilidade)\b/.test(
      draft,
    ) ||
    /\b(?:unidades?|estoque|disponivel|disponiveis|disponibilidade)\b.{0,80}\b(?:chegaram|chegou|voltou|voltaram|incluimos|incluidas|incluido|temos|ja|j[aá])\b/.test(
      draft,
    );
  const orderCta = /\b(?:fazer|finalizar|fechar|seguir)\b.{0,40}\b(?:pedido|compra)\b/.test(
    draft,
  );
  return availability || orderCta;
}

const SUPPORT_COLOR_PATTERN =
  '(?:bege|branco|branca|cinza|preto|preta|marrom|azul|verde|vermelho|vermelha|rosa|amarelo|amarela|grafite|transparente)';
const SUPPORT_COLOR_TERMS = [
  'bege',
  'branco',
  'branca',
  'cinza',
  'preto',
  'preta',
  'marrom',
  'azul',
  'verde',
  'vermelho',
  'vermelha',
  'rosa',
  'amarelo',
  'amarela',
  'grafite',
  'transparente',
];

function draftConfirmsColorAvailability(
  context: ReturnType<typeof inferSuggestionContextFromMessages>,
): boolean {
  const draft = normalizeSupportText(contextCustomInstruction(context));
  if (!draft) return false;
  if (draftDeniedColors(context).length) return false;
  return (
    new RegExp(`\\b(?:temos|tem|tenho|trabalhamos|disponivel|disponiveis)\\b.{0,80}\\b(?:cor|cores|${SUPPORT_COLOR_PATTERN})\\b`).test(
      draft,
    ) ||
    new RegExp(`\\b(?:cor|cores|${SUPPORT_COLOR_PATTERN})\\b.{0,80}\\b(?:temos|tem|tenho|trabalhamos|disponivel|disponiveis)\\b`).test(
      draft,
    )
  );
}

function buyerKnownColors(context: ReturnType<typeof inferSuggestionContextFromMessages>): string[] {
  const buyer = normalizeSupportText(focusBuyerMessage(context));
  const variant = normalizeSupportText(context?.order?.item?.variant);
  const haystack = [buyer, variant].filter(Boolean).join(' ');
  return SUPPORT_COLOR_TERMS.filter((color) => new RegExp(`\\b${color}\\b`).test(haystack));
}

function assistantDeniedColors(
  context: ReturnType<typeof inferSuggestionContextFromMessages>,
): string[] {
  const denied = new Set<string>();
  const assistantMessages = (context?.messages ?? []).filter((message) => message.role === 'assistant');
  for (const message of assistantMessages) {
    const text = normalizeSupportText(message.content);
    if (!text) continue;
    for (const color of SUPPORT_COLOR_TERMS) {
      const colorPattern = color.replace(/\s+/g, '\\s+');
      const beforeDenial = new RegExp(
        `\\b(?:no|na|em|cor|na cor)?\\s*${colorPattern}\\b.{0,90}\\b(?:nao temos|nao tem|nao trabalhamos|sem estoque|indisponivel|nao esta disponivel|nao disponivel)\\b`,
      );
      const denialBefore = new RegExp(
        `\\b(?:nao temos|nao tem|nao trabalhamos|sem estoque|indisponivel|nao esta disponivel|nao disponivel)\\b.{0,90}\\b${colorPattern}\\b`,
      );
      if (beforeDenial.test(text) || denialBefore.test(text)) denied.add(color);
    }
  }
  return [...denied];
}

function deniedColorsInSupportText(text: string | null | undefined): string[] {
  const denied = new Set<string>();
  const normalized = normalizeSupportText(text);
  if (!normalized) return [];
  for (const color of SUPPORT_COLOR_TERMS) {
    const colorPattern = color.replace(/\s+/g, '\\s+');
    const beforeDenial = new RegExp(
      `\\b(?:no|na|em|cor|na cor)?\\s*${colorPattern}\\b.{0,90}\\b(?:nao temos|nao tem|nao trabalhamos|sem estoque|indisponivel|nao esta disponivel|nao disponivel)\\b`,
    );
    const denialBefore = new RegExp(
      `\\b(?:nao temos|nao tem|nao trabalhamos|sem estoque|indisponivel|nao esta disponivel|nao disponivel)\\b.{0,90}\\b${colorPattern}\\b`,
    );
    if (beforeDenial.test(normalized) || denialBefore.test(normalized)) denied.add(color);
  }
  return [...denied];
}

function draftDeniedColors(
  context: ReturnType<typeof inferSuggestionContextFromMessages>,
): string[] {
  return deniedColorsInSupportText(contextCustomInstruction(context));
}

function repeatedDeniedBuyerColor(
  context: ReturnType<typeof inferSuggestionContextFromMessages>,
): string | null {
  const buyerColors = buyerKnownColors(context);
  if (!buyerColors.length) return null;
  const deniedColors = [...new Set([...assistantDeniedColors(context), ...draftDeniedColors(context)])];
  return deniedColors.find((color) => buyerColors.includes(color)) ?? null;
}

function buyerKnownPart(context: ReturnType<typeof inferSuggestionContextFromMessages>): string | null {
  const buyer = normalizeSupportText(focusBuyerMessage(context));
  const match = buyer.match(/\b(haste|hastes|gancho|ganchos|pezinho|pezinhos|rodinha|rodinhas|prato|pratos|pratinho|pratinhos|tampa|tampas|trava|travas)\b/);
  const part = match?.[1];
  if (!part) return null;
  if (part === 'hastes') return 'haste';
  if (part === 'ganchos') return 'gancho';
  if (part === 'pezinhos') return 'pezinho';
  if (part === 'rodinhas') return 'rodinha';
  if (part === 'pratinhos' || part === 'pratos') return 'pratinho';
  if (part === 'tampas') return 'tampa';
  if (part === 'travas') return 'trava';
  return part;
}

function isBinaryProductFeatureQuestion(
  context: ReturnType<typeof inferSuggestionContextFromMessages>,
): boolean {
  const buyer = normalizeSupportText(focusBuyerMessage(context));
  if (!buyer || buyer.length > 220) return false;
  const hasSubject =
    /\b(pratos?|pratinhos?|vasos?|tampas?|hastes?|ganchos?|rodinhas?|pezinhos?|cestos?|pecas?|partes?|produto|item)\b/.test(
      buyer,
    );
  const hasFeatureRelation =
    /\b(grudad\w*|fix\w*|separad\w*|solt\w*|encaix\w*|removiveis?|vem com|junto|preso|serve|cabe|compativel|anti dengue)\b/.test(
      buyer,
    );
  const isAvailabilityOrSale = /\b(vende|vender|valor|preco|estoque|disponivel)\b/.test(buyer);
  return hasSubject && hasFeatureRelation && !isAvailabilityOrSale;
}

function draftConfirmsShipment(
  context: ReturnType<typeof inferSuggestionContextFromMessages>,
): boolean {
  const draft = normalizeSupportText(contextCustomInstruction(context));
  if (!draft) return false;
  return (
    /\b(?:ja|j[aá])\s+(?:foi\s+)?(?:enviad[oa]|despachad[oa]|postad[oa])\b/.test(draft) ||
    /\b(?:foi\s+)?(?:enviad[oa]|despachad[oa]|postad[oa])\b.{0,40}\b(?:hoje|hj)\b/.test(
      draft,
    ) ||
    /\b(?:enviamos|enviei|despachamos|despachei|postamos|postei)\b.{0,50}\b(?:hoje|hj|pedido|produto|item)?\b/.test(
      draft,
    ) ||
    /\b(?:fizemos|realizamos|concluimos|feito|realizado|concluido)\b.{0,50}\b(?:envio|postagem|despacho)\b/.test(
      draft,
    ) ||
    /\b(?:envio|postagem|despacho)\b.{0,50}\b(?:feito|realizado|concluido|fizemos|realizamos|hoje|hj)\b/.test(
      draft,
    ) ||
    /\b(?:pedido|produto|item)\b.{0,50}\b(?:saiu|foi\s+(?:enviad[oa]|despachad[oa]|postad[oa]))\b/.test(
      draft,
    ) ||
    /\b(?:pedido|produto|item)\b.{0,50}\b(?:ja|j[aá])\s+(?:foi\s+)?(?:enviad[oa]|despachad[oa]|postad[oa])\b/.test(
      draft,
    )
  );
}

function fallbackSuggestionPlan(
  context: ReturnType<typeof inferSuggestionContextFromMessages>,
): SuggestionPlan {
  const intent = compactContextText(context?.intent, 80);
  const lastBuyer = focusBuyerMessage(context);
  const lower = lastBuyer
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  const openedReturnDraft = mentionsOpenedReturnDraft(context);
  const missingItemRefundFlow = mentionsMissingItemRefundFlow(context);
  const shipmentDraft = draftConfirmsShipment(context);
  const colorAvailabilityDraft = draftConfirmsColorAvailability(context);
  const availabilityDraft = draftConfirmsAvailability(context);
  const deniedBuyerColor = repeatedDeniedBuyerColor(context);
  const buyerPart = buyerKnownPart(context);
  const binaryFeatureQuestion = isBinaryProductFeatureQuestion(context);
  const positivePurchaseFeedback = isPositivePurchaseFeedback(lastBuyer);
  const sendRequest =
    /\b(?:pode|consegue|conseguem|tem como|favor|por favor|quero|queria|preciso)\b.{0,80}\b(?:enviar|mandar|separar|postar)\b/.test(
      lower,
    ) ||
    /\b(?:enviar|mandar|separar|postar)\b.{0,80}\b(?:hoje|hj|cinza|preto|preta|pretos|pretas|branco|branca|marrom|azul|verde|vermelho|rosa|\d{1,3})\b/.test(
      lower,
    ) ||
    isPreShipmentSendRequest(lower);
  const preferenceDetail =
    /\b(cor|cinza|preto|preta|pretos|pretas|branco|branca|marrom|azul|verde|vermelho|vermelha|rosa|aleator|sortid|hoje|hj|\d{1,3})\b/.test(
      lower,
    );
  const action: SuggestionPlan['action'] =
    deniedBuyerColor
      ? 'product_question'
      : missingItemRefundFlow
        ? 'missing_item_refund_followup'
      : openedReturnDraft
      ? 'return_or_broken_transport'
      : shipmentDraft
        ? 'order_preference'
      : colorAvailabilityDraft
        ? 'order_preference'
      : availabilityDraft
        ? 'product_question'
      : binaryFeatureQuestion
        ? 'binary_product_feature_question'
      : buyerPart && /\b(vende|vender|tem|igual|separado|avuls|avulsa|avulso)\b/.test(lower)
        ? 'product_usage'
      : (positivePurchaseFeedback || /\b(entregue|chegou)\b/.test(lower)) && !/\b(nao|n|não)\s+(recebi|chegou)\b/.test(lower)
      ? 'delivered_positive_close'
      : (sendRequest && preferenceDetail) ||
          isPreShipmentSendRequest(lower) ||
          /\b(cor|cinza|preto|branco|marrom|azul|verde|vermelho|rosa|aleator)/.test(lower)
        ? 'order_preference'
        : intent === 'delivery_issue'
          ? 'logistics_support'
          : intent === 'shopee_redirect'
            ? 'return_or_broken_transport'
            : intent === 'gratitude'
              ? 'thanks_close'
              : intent === 'acknowledgement'
                ? 'acknowledgement_close'
                : intent === 'product_card_only'
                  ? 'product_card_only'
      : 'needs_clarification';

  return {
    action,
    last_buyer_meaning: lastBuyer,
    facts_to_use: [
      context?.product?.title ? `Produto visível: ${compactContextText(context.product.title)}` : '',
      context?.order?.status ? `Status do pedido: ${compactContextText(context.order.status)}` : '',
      context?.order?.item?.variant
        ? `Variação/cor visível: ${compactContextText(context.order.item.variant)}`
        : '',
      missingItemRefundFlow
        ? 'Fluxo visível: item faltante com reembolso/devolução já em andamento na Shopee'
        : '',
      `Última mensagem: ${lastBuyer}`,
    ].filter(Boolean),
    forbidden_topics:
      shipmentDraft
        ? ['vamos separar', 'vou separar', 'priorizar envio', 'tentar enviar', 'caso nao seja possivel separar']
        : deniedBuyerColor
        ? [
            'vamos separar',
            `enviar ${deniedBuyerColor}`,
            `mandar ${deniedBuyerColor}`,
            `preparar ${deniedBuyerColor}`,
          ]
        : colorAvailabilityDraft
          ? ['seguir cor pedida pelo comprador se o rascunho trouxe outra cor', 'inventar disponibilidade de outra cor']
        : availabilityDraft
        ? ['avisar quando atualizar', 'acompanhar atualização', 'deixar por dentro', 'estoque pendente']
        : action === 'delivered_positive_close'
        ? ['rastreio', 'transportadora', 'suporte da Shopee', 'devolução']
        : action === 'order_preference'
          ? isPreShipmentSendRequest(lower)
            ? ['transportadora', 'rastreio', 'suporte da Shopee', 'devolução']
            : ['pedir confirmação da cor já informada', 'enviar cor aleatória']
        : action === 'binary_product_feature_question'
            ? ['pedir foto', 'pedir confirmacao do que ja foi perguntado', 'responder todas as opcoes como vou verificar']
          : action === 'missing_item_refund_followup'
            ? ['avaria', 'transporte', 'produto quebrado', 'pedir foto ou vídeo', 'voltar para diagnóstico']
          : ['inventar dados não visíveis'],
    safe_next_step:
      action === 'missing_item_refund_followup'
        ? 'pedir desculpas pelo item faltante, reconhecer que o reembolso/solicitação já está pelo fluxo da Shopee e orientar o comprador a falar com o suporte da Shopee pelo botão/link enviado quando o app não permite selecionar valor parcial do kit; não chamar de avaria ou transporte'
        : action === 'return_or_broken_transport' && openedReturnDraft
        ? 'pedir desculpas, reconhecer que a solicitação de devolução já foi aberta pelo app da Shopee, orientar o comprador a acompanhar pelo app/suporte da Shopee e não prometer acompanhamento ativo pela loja'
        : deniedBuyerColor
          ? `reconhecer que ${deniedBuyerColor} infelizmente nao temos mesmo, nao prometer separar/enviar essa cor e fechar oferecendo ajuda com outra opcao`
        : shipmentDraft
          ? 'informar que o pedido/produto ja foi enviado; nao retomar preferencia nova do comprador, nao falar em alterar pedido e nao transformar em acao futura'
        : colorAvailabilityDraft
          ? 'informar a cor/variacao disponivel no rascunho do vendedor; se o comprador pediu outra cor, apresentar a alternativa sem prometer a cor pedida'
        : availabilityDraft
          ? 'informar que as novas unidades já estão disponíveis/incluídas e convidar o comprador a fazer ou finalizar o pedido, sem prometer avisar atualização futura'
        : action === 'delivered_positive_close'
        ? 'agradecer o aviso, demonstrar alívio e fechar com disponibilidade'
        : action === 'order_preference'
          ? isPreShipmentSendRequest(lower)
            ? 'confirmar que a loja vai separar/priorizar o envio conforme o pedido do comprador e avisar antes se houver impossibilidade; não tratar como rastreio, transportadora ou suporte da Shopee'
            : 'confirmar que a preferência será seguida e avisar antes caso não seja possível'
          : action === 'binary_product_feature_question'
            ? 'gerar tres opcoes: uma confirmando como sim, uma negando como nao e uma neutra dizendo que vai verificar com a equipe'
          : buyerPart && action === 'product_usage'
          ? `responder sobre ${buyerPart} ja mencionada, sem pedir confirmacao da peca novamente`
          : 'responder diretamente à última mensagem usando somente fatos visíveis',
    confidence: 0.35,
  };
}

function normalizeSupportText(value: string | null | undefined): string {
  return compactContextText(value, 800)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function isPureThanksOrClosure(text: string): boolean {
  const normalized = normalizeSupportText(text)
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized || normalized.length > 140) return false;
  const thanks = /\b(obrigad[ao]s?|obg|brigad[ao]s?|valeu|vlw|agradeco|gratidao)\b/.test(normalized);
  const resolved = /\b(deu certo|funcionou|consegui|resolvid[ao]|deus te abencoe|deus abencoe)\b/.test(normalized);
  const asksMore = /\b(como|faco|fazer|resgatar|problema|duvida|quebrad|faltou|nao|n)\b/.test(
    normalized.replace(/\bdeu certo\b/g, ''),
  );
  return thanks && (resolved || !asksMore);
}

function isPureAcknowledgement(text: string): boolean {
  const normalized = normalizeSupportText(text)
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (
    normalized.length > 0 &&
    normalized.length < 60 &&
    /^(?:ok|okay|blz|beleza|certo|certinho|ta|ta bom|tudo bem|td bem|show|combinado|fechado|tranquilo|tranquila|perfeito)(?:\s+(?:entao|obrigad[ao]|obg|valeu|vlw))*$/.test(
      normalized,
    )
  );
}

function isPositivePurchaseFeedback(text: string): boolean {
  const normalized = normalizeSupportText(text)
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized || normalized.length > 180) return false;
  const praise =
    /\b(gostei|amei|adorei|muito bom|muito boa|otimo|otima|excelente|perfeito|perfeita|maravilhoso|maravilhosa)\b/.test(
      normalized,
    );
  const purchase = /\b(compra|pedido|produto|item|recebi|chegou)\b/.test(normalized);
  const complaint = /\b(nao|n|ruim|defeito|quebrad|faltou|faltando|demora|atras|devolu|reembolso|estorno|problema)\b/.test(
    normalized,
  );
  return praise && purchase && !complaint;
}

function isPreShipmentSendRequest(text: string): boolean {
  const normalized = normalizeSupportText(text)
    .replace(/[^a-z0-9\s>/-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return false;
  const sendVerb = '(?:enviar|envie|enviem|envia|envio|enviado|mandar|mande|mandem|postar|poste|postem|postagem|despachar|despache|despachem|despacho|separar|separe|separem)';
  const urgency = '(?:hoje|hj|rapido|mais rapido|urgente|quanto antes|assim que possivel|o quanto antes)';
  return (
    new RegExp(`\\b(?:pode|consegue|conseguem|tem como|favor|por favor|preciso|queria|quero|gostaria)\\b.{0,120}\\b${sendVerb}\\b`).test(
      normalized,
    ) ||
    new RegExp(`\\b${sendVerb}\\b.{0,120}\\b${urgency}\\b`).test(normalized) ||
    new RegExp(`\\b${urgency}\\b.{0,120}\\b${sendVerb}\\b`).test(normalized) ||
    /\b(?:mandar|postar|despachar|enviar)\b.{0,80}\b(?:logo|cedo|rapido)\b/.test(
      normalized,
    )
  );
}

function coerceSuggestionPlanFromContext(
  plan: SuggestionPlan,
  context: ReturnType<typeof inferSuggestionContextFromMessages>,
): SuggestionPlan {
  const currentTurn = currentBuyerTurnText(context);
  const lastBuyer =
    currentTurn ||
    (context?.contextSnapshot?.lastBuyerMessage?.text ?? lastVisibleBuyerMessage(context));
  const lower = normalizeSupportText(lastBuyer);
  const draftLower = normalizeSupportText(contextCustomInstruction(context));
  const openedReturnDraft = mentionsOpenedReturnDraft(context);
  const missingItemRefundFlow = mentionsMissingItemRefundFlow(context);
  const shipmentDraft = draftConfirmsShipment(context);
  const colorAvailabilityDraft = draftConfirmsColorAvailability(context);
  const availabilityDraft = draftConfirmsAvailability(context);
  const deniedBuyerColor = repeatedDeniedBuyerColor(context);
  const buyerPart = buyerKnownPart(context);
  const binaryFeatureQuestion = isBinaryProductFeatureQuestion(context);
  const orderStatus = normalizeSupportText(context?.order?.status);
  const productTitle =
    compactContextText(
      context?.contextSnapshot?.subject?.title ??
        context?.product?.title ??
        context?.order?.item?.title,
      180,
    ) || 'o item';

  const nonReceipt =
    /\b(?:nao|n)\s+(?:recebi|recebeu|chegou)\b/.test(lower) ||
    /\bsem\s+(?:me\s+)?entregar\b/.test(lower) ||
    /\bdeu baixa\b.{0,80}\b(?:sem|nao|n)\b.{0,32}\bentreg/.test(lower) ||
    /\bentregador\b.{0,80}\b(?:sem|nao|n)\b.{0,32}\bentreg/.test(lower);
  const deliveryDelay =
    nonReceipt ||
    /\b(entrega atrasad|demora na entrega|demorando na entrega|atrasou|atrasad[ao]|rastreio|rastreamento|transportadora|nao chegou|n chegou)\b/.test(
      lower,
    );
  const positivePurchaseFeedback = isPositivePurchaseFeedback(lastBuyer);
  const deliveredPositive =
    positivePurchaseFeedback ||
    !nonReceipt &&
    (/\b(?:pedido|produto|compra|encomenda)\b.{0,60}\b(?:foi|esta|ta|consta|aparece|apareceu|chegou)?\s*(?:entregue|chegou)\b/.test(
      lower,
    ) ||
      /\b(?:chegou|entregue)\b.{0,32}\b(?:hoje|hj|certinho|certo|com sucesso)?\b/.test(lower));
  const orderPreference =
    (/\b(cor|cinza|preto|preta|pretos|pretas|branco|branca|marrom|azul|verde|vermelho|vermelha|rosa|aleator|sortid|\d{1,3})\b/.test(
      lower,
    ) &&
      /\b(confirmar|confirma|mandar|enviar|envio|separar|postar|falta|preferencia|preferência|menino|menina|hoje|hj)\b/.test(
        lower,
      )) ||
    /\b(?:pode|consegue|conseguem|tem como|favor|por favor|quero|queria|preciso)\b.{0,80}\b(?:enviar|mandar|separar|postar)\b/.test(
      lower,
    ) ||
    isPreShipmentSendRequest(lower);
  const payment =
    /\b(paguei|pago|pagou|pagamento|fiz.{0,24}pagamento|pix|boleto|cartao)\b/.test(lower) ||
    /\ba pagar\b/.test(orderStatus);
  const returnOrBroken =
    openedReturnDraft ||
    missingItemRefundFlow ||
    /\b(reembols|devolu|estorno)\b/.test(lower) ||
    /\b(devolu|pedido de devolucao|solicitacao de devolucao)\b/.test(draftLower) ||
    /\b(?:veio|chegou|recebi|entregou)\b.{0,50}\b(?:quebrad|avariad|danificad)\b/.test(lower);
  const complaint =
    /\b(nao fecha|nao gostei|nao compraria|defeit|estragad|veio diferent|produto ruim|faltou|faltando|quebrou)\b/.test(
      lower,
    );
  const productCardOnly =
    !currentTurn &&
    (context?.contextSnapshot?.lastBuyerMessage?.kind === 'product_card' ||
      context?.intent === 'product_card_only');

  let action: SuggestionPlan['action'] | null = null;
  let safeNextStep = plan.safe_next_step;
  let forbiddenTopics = plan.forbidden_topics;

  if (deniedBuyerColor) {
    action = 'product_question';
    safeNextStep = `reconhecer que ${deniedBuyerColor} infelizmente nao temos mesmo, nao prometer separar/enviar essa cor e fechar oferecendo ajuda com outra opcao`;
    forbiddenTopics = [
      'vamos separar',
      `enviar ${deniedBuyerColor}`,
      `mandar ${deniedBuyerColor}`,
      `preparar ${deniedBuyerColor}`,
    ];
  } else if (shipmentDraft) {
    action = 'order_preference';
    safeNextStep =
      'informar que o pedido/produto ja foi enviado; nao retomar preferencia nova do comprador, nao falar em alterar pedido e nao transformar em acao futura';
    forbiddenTopics = [
      'vamos separar',
      'vou separar',
      'priorizar envio',
      'tentar enviar',
      'caso nao seja possivel separar',
      'preferência fica registrada',
      'alterar pedido',
      'mudar o envio',
    ];
  } else if (colorAvailabilityDraft) {
    action = 'order_preference';
    safeNextStep =
      'informar a cor/variacao disponivel no rascunho do vendedor; se o comprador pediu outra cor, apresentar a alternativa sem prometer a cor pedida';
    forbiddenTopics = [
      'seguir cor pedida pelo comprador se o rascunho trouxe outra cor',
      'inventar disponibilidade de outra cor',
    ];
  } else if (availabilityDraft) {
    action = 'product_question';
    safeNextStep =
      'informar que as novas unidades já estão disponíveis/incluídas e convidar o comprador a fazer/finalizar o pedido; não prometer acompanhar atualização futura';
    forbiddenTopics = [
      'avisar quando atualizar',
      'acompanhar atualização',
      'deixar por dentro',
      'estoque pendente',
    ];
  } else if (isPureThanksOrClosure(lastBuyer)) {
    action = 'thanks_close';
    safeNextStep = 'responder ao agradecimento e fechar com disponibilidade curta';
    forbiddenTopics = ['produto', 'pedido', 'rastreio', 'transportadora', 'Shopee', 'devolução'];
  } else if (isPureAcknowledgement(lastBuyer)) {
    action = 'acknowledgement_close';
    safeNextStep = 'fechar de forma curta, sem puxar assunto novo';
    forbiddenTopics = ['produto', 'pedido', 'rastreio', 'transportadora', 'Shopee', 'devolução'];
  } else if (deliveredPositive) {
    action = 'delivered_positive_close';
    safeNextStep = 'dizer que bom que chegou, agradecer o aviso e fechar com disponibilidade';
    forbiddenTopics = ['rastreio', 'transportadora', 'suporte da Shopee', 'devolução'];
  } else if (orderPreference) {
    action = 'order_preference';
    safeNextStep = isPreShipmentSendRequest(lower)
      ? 'confirmar que a loja vai separar/priorizar o envio conforme o pedido do comprador e avisar antes se houver impossibilidade; não tratar como rastreio, transportadora ou suporte da Shopee'
      : 'confirmar que a loja vai separar/enviar a cor ou variação pedida e avisar antes se houver impossibilidade';
    forbiddenTopics = isPreShipmentSendRequest(lower)
      ? ['transportadora', 'rastreio', 'suporte da Shopee', 'devolução']
      : ['pedir confirmação da preferência já informada', 'envio aleatório'];
  } else if (missingItemRefundFlow) {
    action = 'missing_item_refund_followup';
    safeNextStep =
      'pedir desculpas pelo item faltante, reconhecer que o caso já está no fluxo de reembolso/solicitação da Shopee e orientar o comprador a falar com o suporte da Shopee pelo botão/link já enviado quando o app não permite selecionar valor parcial do kit; não chamar de avaria ou transporte';
    forbiddenTopics = [
      'avaria',
      'transporte',
      'produto quebrado',
      'pedir foto ou vídeo',
      'voltar para diagnóstico',
      'dizer que chegou quebrado',
    ];
  } else if (deliveryDelay) {
    action = 'logistics_support';
    safeNextStep =
      'pedir desculpas, orientar rastreio no app, explicar que a loja não tem contato direto com a transportadora e enviar o botão do suporte da Shopee';
    forbiddenTopics = ['devolução', 'reembolso', 'estorno', 'Solicitar devolução'];
  } else if (returnOrBroken) {
    action = 'return_or_broken_transport';
    safeNextStep = openedReturnDraft
      ? 'pedir desculpas, reconhecer que o pedido/solicitação de devolução já foi aberto pelo app da Shopee, orientar o comprador a acompanhar pelo app/suporte da Shopee e não prometer acompanhamento ativo pela loja'
      : 'pedir desculpas pela avaria e orientar solicitação de devolução pelo app da Shopee ou suporte da Shopee';
    forbiddenTopics = openedReturnDraft
      ? ['reembolso', 'estorno', 'pedir foto ou vídeo', 'voltar para diagnóstico']
      : ['reembolso', 'estorno', 'culpar o comprador'];
  } else if (payment) {
    action = 'payment_followup';
    safeNextStep = 'informar que a Shopee confirma o pagamento no sistema e que o pedido atualiza quando aprovar';
    forbiddenTopics = ['confirmar aprovação sem aparecer no sistema', 'inventar prazo'];
  } else if (complaint) {
    action = 'complaint_store_solution';
    safeNextStep = 'pedir desculpas e solicitar foto ou vídeo curto do problema para orientar a solução pela loja';
    forbiddenTopics = ['devolução automática', 'reembolso', 'estorno', 'culpar o comprador'];
  } else if (binaryFeatureQuestion) {
    action = 'binary_product_feature_question';
    safeNextStep =
      'gerar tres opcoes de decisao para a pergunta binaria: uma confirmando como sim, uma negando como nao e uma neutra dizendo que vai verificar com a equipe';
    forbiddenTopics = [
      'pedir foto',
      'pedir confirmação do que já foi perguntado',
      'responder todas as opções como vou verificar',
    ];
  } else if (productCardOnly) {
    action = 'product_card_only';
    safeNextStep = `perguntar de forma natural qual dúvida o comprador tem sobre ${productTitle}`;
    forbiddenTopics = ['estoque', 'disponibilidade', 'catálogo', 'venda garantida', 'peça interna sem ser perguntada'];
  } else if (buyerPart && /\b(vende|vender|tem|igual|separado|avuls|avulsa|avulso)\b/.test(lower)) {
    action = 'product_usage';
    safeNextStep = `responder sobre ${buyerPart} ja mencionada pelo comprador, sem pedir confirmacao da peça novamente`;
    forbiddenTopics = ['pedir confirmação da peça já mencionada', 'qual parte', 'qual peça'];
  }

  const shouldForcePlan =
    Boolean(
      deniedBuyerColor ||
        missingItemRefundFlow ||
        shipmentDraft ||
        colorAvailabilityDraft ||
        availabilityDraft,
    ) ||
    Boolean(binaryFeatureQuestion) ||
    Boolean(buyerPart && action === 'product_usage');
  if (!action || (action === plan.action && !shouldForcePlan)) return plan;
  return {
    ...plan,
    action,
    facts_to_use: [
      `Última mensagem real do comprador: ${compactContextText(lastBuyer, 240)}`,
      ...plan.facts_to_use,
    ].slice(0, 12),
    forbidden_topics: forbiddenTopics,
    safe_next_step: safeNextStep,
    confidence: Math.max(plan.confidence ?? 0, 0.9),
  };
}

function buildSuggestionAnalysisMessages(params: {
  storeName: string;
  tone: string;
  length: string;
  context: ReturnType<typeof inferSuggestionContextFromMessages>;
}): ChatMessage[] {
  const context = params.context;
  const recentMessages = (context?.messages ?? [])
    .slice(-8)
    .map((message) => {
      const label = message.role === 'assistant' ? 'Atendente' : 'Comprador';
      return `${label}: ${compactContextText(message.content, 500)}`;
    })
    .join('\n');
  const productTitle = compactContextText(context?.product?.title, 240);
  const orderTitle = compactContextText(context?.order?.item?.title, 240);
  const orderVariant = compactContextText(context?.order?.item?.variant, 120);
  const orderStatus = compactContextText(context?.order?.status, 80);
  const customInstruction = compactContextText(context?.customInstruction, 500);
  const snapshot = context?.contextSnapshot;
  const currentTurn = currentBuyerTurnText(context);
  const deniedBuyerColor = repeatedDeniedBuyerColor(context);
  const missingItemRefundFlow = mentionsMissingItemRefundFlow(context);
  const buyerPart = buyerKnownPart(context);
  const facts = (context?.order?.facts ?? [])
    .map((fact) => compactContextText(fact, 180))
    .filter(Boolean)
    .slice(0, 10)
    .join(' | ');

  return [
    {
      role: 'system',
      content: [
        `Você é a camada de análise de atendimento da loja "${params.storeName}".`,
        'Sua tarefa é entender a situação ANTES de escrever respostas. A última mensagem real do comprador é soberana.',
        'Não escreva resposta final ao cliente. Retorne apenas JSON válido.',
      ].join(' '),
    },
    {
      role: 'user',
      content: [
        'Analise a conversa da Shopee e produza um plano de atendimento.',
        `Tom pedido: ${params.tone}. Tamanho pedido: ${params.length}.`,
        context?.intent ? `Intent heurístico recebido: ${context.intent}. Pode estar errado.` : '',
        productTitle ? `Produto visível: ${productTitle}` : '',
        snapshot?.id ? `Snapshot da extensão: ${snapshot.id}` : '',
        snapshot?.lastBuyerMessage?.text
          ? `Última mensagem real do comprador: ${compactContextText(snapshot.lastBuyerMessage.text, 500)}`
          : '',
        currentTurn
          ? `Turno atual completo do comprador: ${compactContextText(currentTurn, 700)}`
          : '',
        snapshot?.subject?.title
          ? `Assunto selecionado pela extensão: ${compactContextText(snapshot.subject.title, 240)} (fonte ${snapshot.subject.source ?? 'desconhecida'}, confiança ${snapshot.subject.confidence ?? 'n/a'})`
          : '',
        snapshot?.warnings?.length
          ? `Alertas de contexto: ${snapshot.warnings.map((warning) => compactContextText(warning, 180)).join(' | ')}`
          : '',
        snapshot?.quality
          ? `Qualidade do snapshot: ${snapshot.quality.status ?? 'desconhecida'}; score ${snapshot.quality.score ?? 'n/a'}; ${snapshot.quality.summary ? compactContextText(snapshot.quality.summary, 220) : ''}`
          : '',
        snapshot?.quality?.blockers?.length
          ? `Bloqueios do snapshot: ${snapshot.quality.blockers.map((code) => compactContextText(code, 80)).join(' | ')}`
          : '',
        customInstruction
          ? `Rascunho/instrução atual do vendedor: ${customInstruction}`
          : '',
        customInstruction && /devolu/i.test(customInstruction)
          ? 'Se o rascunho do vendedor diz que já abriu pedido/solicitação de devolução, preserve esse fato, não volte a pedir foto/vídeo ou diagnóstico e não prometa acompanhamento ativo pela loja; oriente acompanhar pelo app/suporte da Shopee.'
          : '',
        missingItemRefundFlow
          ? 'Fluxo crítico detectado: item faltante + reembolso/devolução já em andamento na Shopee. NÃO trate como avaria/transporte/produto quebrado. O próximo passo é orientar o comprador dentro do fluxo da Shopee, especialmente suporte/atendimento da Shopee se o app não permitir valor parcial do kit.'
          : '',
        customInstruction && draftConfirmsAvailability(context)
          ? 'Se o rascunho diz que novas unidades foram incluídas/chegaram/estão disponíveis, preserve isso como disponibilidade atual e convide o comprador a fazer/finalizar o pedido. Não transforme em promessa futura de avisar, acompanhar atualização ou "deixar por dentro".'
          : '',
        customInstruction && draftConfirmsColorAvailability(context)
          ? 'Se o rascunho diz que temos uma cor/variação específica, preserve essa cor como verdade da loja. Se o comprador pediu outra cor, apresente a alternativa do rascunho e não prometa a cor pedida pelo comprador.'
          : '',
        customInstruction && draftDeniedColors(context).length
          ? `Se o rascunho informa que NÃO temos ${draftDeniedColors(context).join(', ')}, preserve essa negativa. Não prometa separar, enviar ou preparar essa cor.`
          : '',
        customInstruction && draftConfirmsShipment(context)
          ? 'Se o rascunho diz que já foi enviado, enviamos hoje, fizemos o envio hoje, postamos ou despachamos, preserve isso como fato concluído. Não transforme em "vamos separar", "priorizar envio", "tentar enviar hoje" ou qualquer ação futura. Se o comprador pediu cor/quantidade depois disso, NÃO diga que a preferência ficou registrada e NÃO fale em alterar/mudar pedido; apenas confirme que já foi enviado e feche com disponibilidade.'
          : '',
        deniedBuyerColor
          ? `Memória crítica: a loja já informou que NÃO tem ${deniedBuyerColor}, e o comprador voltou a insistir nessa cor. A resposta correta deve reconhecer que infelizmente ${deniedBuyerColor} não temos mesmo no momento. Proibido prometer separar, enviar, mandar ou preparar ${deniedBuyerColor}.`
          : '',
        buyerPart
          ? `Peça já mencionada pelo comprador: ${buyerPart}. Se a pergunta for sobre venda/reposição dessa peça no produto visível, NÃO peça confirmação da peça de novo; responda usando ${buyerPart}.`
          : '',
        orderTitle ? `Produto do pedido: ${orderTitle}` : '',
        orderStatus ? `Status do pedido: ${orderStatus}` : '',
        orderVariant ? `Variação/cor visível: ${orderVariant}` : '',
        facts ? `Fatos visíveis do pedido: ${facts}` : '',
        recentMessages ? `Histórico recente:\n${recentMessages}` : '',
        '',
        'Ações possíveis: greeting, thanks_close, acknowledgement_close, delivered_positive_close, order_preference, payment_followup, product_question, product_card_only, product_usage, binary_product_feature_question, complaint_store_solution, logistics_support, missing_item_refund_followup, return_or_broken_transport, needs_clarification.',
        'Regras de decisão:',
        '- Se o comprador mandou várias bolhas seguidas, analise o turno inteiro como uma única mensagem. Ex.: "Pode enviar hj, por favor? 2 pretas" é order_preference, não produto sem pergunta.',
        '- Se o comprador disse que o pedido/produto foi entregue ou chegou, e não disse que falta receber, é delivered_positive_close.',
        '- Se o comprador elogiou a compra/produto, como "Gostei muito da minha compra, muito bom", é delivered_positive_close. Responda ao elogio e não cite produto específico.',
        '- Se o comprador só pediu para confirmar cor/variação e não mandar aleatória, é order_preference.',
        '- Se o comprador pediu para enviar, postar, despachar ou separar o pedido rápido/hoje/quanto antes enquanto o pedido ainda está antes do envio, é order_preference. NÃO trate como logística, rastreio, transportadora ou suporte da Shopee.',
        '- Se a loja já negou uma cor/variação no histórico e o comprador insiste nela, NÃO é nova preferência operacional: reconheça a indisponibilidade e ofereça ajuda com alternativa.',
        '- Se o comprador perguntou por uma peça específica visível no produto/card, como haste ou gancho, responda sobre essa peça; não peça para confirmar a peça novamente.',
        '- Se o comprador fez pergunta binária sobre característica física do produto, como "o prato é fixo ou separado?", é binary_product_feature_question: as 3 sugestões devem ser sim, não e verificar com a equipe.',
        '- Se o comprador disse que não recebeu, atrasou, deu baixa sem entregar ou pergunta logística, é logistics_support.',
        '- Se o histórico mostra item faltante e o comprador já está em reembolso/devolução pela Shopee, principalmente quando diz que não consegue selecionar valor parcial porque era kit, é missing_item_refund_followup. Proibido chamar de avaria, transporte ou produto quebrado.',
        '- Se o produto chegou quebrado/avariado com pedido de devolução, é return_or_broken_transport.',
        '- Se só agradeceu/ok/deu certo, é fechamento curto.',
        'Responda APENAS JSON no formato:',
        '{"action":"...","last_buyer_meaning":"...","facts_to_use":["..."],"forbidden_topics":["..."],"safe_next_step":"...","confidence":0.0}',
      ]
        .filter(Boolean)
        .join('\n'),
    },
  ];
}

function buildPlanConditioningMessage(plan: SuggestionPlan): ChatMessage {
  return {
    role: 'system',
    content: [
      'PLANO DE ATENDIMENTO VALIDADO PELO BACKEND:',
      `Ação correta: ${plan.action}`,
      `Sentido da última mensagem do comprador: ${plan.last_buyer_meaning}`,
      plan.facts_to_use.length ? `Fatos obrigatórios a usar: ${plan.facts_to_use.join(' | ')}` : '',
      plan.forbidden_topics.length
        ? `Assuntos proibidos nesta resposta: ${plan.forbidden_topics.join(' | ')}`
        : '',
      `Próximo passo seguro: ${plan.safe_next_step}`,
      'As 3 sugestões finais devem obedecer este plano mesmo que algum prompt/stance anterior conflite. Preserve as keys das stances apenas para a UI.',
    ]
      .filter(Boolean)
      .join('\n'),
  };
}

function buildDraftPreservationMessages(
  context: ReturnType<typeof inferSuggestionContextFromMessages>,
): ChatMessage[] {
  const draft = compactContextText(context?.customInstruction, 500);
  if (!draft) return [];
  return [
    {
      role: 'system',
      content: [
        'MODO APRIMORAR RASCUNHO DO VENDEDOR:',
        `Rascunho original: ${draft}`,
        'O rascunho do vendedor é a fonte primária da resposta. Preserve a intenção, fatos, decisões, códigos, cores, quantidades, links, cupons e limitações que aparecem nele.',
        'Sua tarefa é melhorar humanidade, clareza, pedido de desculpas e naturalidade de chat, sem trocar o assunto, sem adicionar produto não mencionado e sem transformar fato concluído em promessa futura.',
        'Se o rascunho contradisser a última preferência do comprador, siga o rascunho como decisão mais recente da loja e explique com cuidado.',
      ].join('\n'),
    },
  ];
}

function shouldSkipLearnedExamplesForPlan(
  plan: SuggestionPlan,
  intelligence?: ConversationIntelligenceState,
): boolean {
  if (intelligence?.memoryPolicy === 'block') return true;
  return (
    plan.action === 'thanks_close' ||
    plan.action === 'acknowledgement_close' ||
    plan.action === 'delivered_positive_close'
  );
}

function shouldUseDeterministicGuardrailFirst(params: {
  plan: SuggestionPlan;
  intelligence: ConversationIntelligenceState;
  hasSellerDraft: boolean;
}): boolean {
  const { plan, intelligence, hasSellerDraft } = params;
  const criticalSignals = [
    'denied_color_repeat',
    'seller_draft_denies_color',
    'seller_draft_says_already_sent',
    'seller_draft_confirms_available_color',
    'seller_draft_confirms_availability',
    'seller_draft_opened_return',
    'pure_thanks_or_closure',
    'pure_acknowledgement',
    'positive_purchase_feedback',
    'delivered_positive',
    'non_receipt_or_false_delivery',
    'delivery_delay',
    'binary_product_feature_question',
    'product_card_only',
    'order_preference',
  ];
  const draftCriticalSignals = criticalSignals.filter(
    (signal) => signal !== 'order_preference' && signal !== 'product_card_only',
  );
  if (plan.action === 'missing_item_refund_followup') {
    return true;
  }
  if (hasSellerDraft) {
    return intelligence.signals.some((signal) => draftCriticalSignals.includes(signal));
  }
  if (
    intelligence.signals.some((signal) => criticalSignals.includes(signal))
  ) {
    return true;
  }
  if (intelligence.confidence < 0.94) return false;
  return [
    'thanks_close',
    'acknowledgement_close',
    'delivered_positive_close',
    'order_preference',
    'product_card_only',
    'binary_product_feature_question',
    'logistics_support',
  ].includes(plan.action);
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
    const mediaMessage = buildMediaAttachmentContextMessage(body.mediaAttachments);
    const mediaInputs = normalizeMediaAttachmentsForOpenAI(body.mediaAttachments);

    const assembled: ChatMessage[] = [
      { role: 'system', content: systemPrompt },
      ...(mediaMessage ? [mediaMessage] : []),
      ...fewShotMessages,
      ...historyMessages,
      ...incoming,
    ];

    let providerRes: ProviderResponse;
    try {
      if (providerId === 'openai') {
        providerRes = await callOpenAIWithMediaFallback({
          apiKey,
          model,
          messages: assembled,
          imageInputs: mediaInputs,
        }, { buyerId: body.buyerId, stage: 'completion' });
      } else {
        providerRes = await callProvider(providerId, apiKey, model, assembled);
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
//   4. Credit cost is computed after model calls and debited synchronously
//      before returning, so the UI credit count cannot drift from Postgres.
//   5. Suggestions now run as planner + writer: first a small JSON analysis
//      decides the correct support action from the last buyer message and
//      visible order/product facts, then the final JSON response is conditioned
//      on that validated plan. This makes the model, not regex, own the
//      conversation understanding while preserving schema checks and fallback.
//   6. A deterministic quality gate validates the final JSON against the plan:
//      wrong product/topic, unnecessary confirmation, return/logistics mixups,
//      duplicated variants, and forbidden topics trigger one repair call. If
//      the repair still fails, we return a conservative safe fallback.
//   7. OpenAI calls use `response_format: json_object`, bounded
//      `max_completion_tokens`, and controlled reasoning effort so GPT-5
//      leaves room for visible JSON instead of spending the whole cap on
//      invisible reasoning.
//
// Net target: more robust suggestions with acceptable latency. Planner adds
// one small model call, but prevents whole classes of wrong-flow replies.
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
    const idempotencyKey = normalizeSuggestionIdempotencyKey(
      body.clientRequestId ?? body.idempotencyKey,
    );

    if (idempotencyKey) {
      const replay = await loadRecentSuggestionReplay({
        userId: user.id,
        buyerId: body.buyerId,
        idempotencyKey,
      });
      if (replay) {
        const replayPayload: {
          id: string;
          content: string;
          model: string;
          creditsUsed: number;
          creditsRemaining: number;
          usedByok: boolean;
          latencyMs: number;
          idempotentReplay: boolean;
          analysisPlan?: SuggestionPlan;
          conversationIntelligence?: ConversationIntelligenceState;
          quality?: SuggestionResponseQuality;
        } & SuggestResponseContractFields = {
          id: replay.id,
          content: replay.content,
          model: replay.model,
          creditsUsed: 0,
          creditsRemaining: user.credits,
          usedByok: replay.usedByok,
          latencyMs: Date.now() - startedAt,
          idempotentReplay: true,
          ...suggestResponseContractFields(),
        };
        if (shouldExposeSuggestionDebug(user)) {
          replayPayload.analysisPlan = replay.metadata.analysisPlan;
          replayPayload.conversationIntelligence = replay.metadata.conversationIntelligence;
          replayPayload.quality = replay.metadata.quality;
        }
        logger.info(
          {
            buyerId: body.buyerId,
            idempotencyKey,
            replayId: replay.id,
          },
          'suggest: idempotent replay',
        );
        res.json(replayPayload);
        return;
      }
    }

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
    const requestedStanceKeys = extractRequestedStanceKeys(incoming);
    const suggestionContext =
      body.suggestionContext ?? inferSuggestionContextFromMessages(incoming);
    const contextQuality = suggestionContext?.contextSnapshot?.quality;
    if (contextQuality?.status && contextQuality.status !== 'ready') {
      res.status(409).json({
        error: 'context_not_ready',
        detail:
          contextQuality.summary ||
          'A conversa ainda não estabilizou. Tente gerar novamente em alguns segundos.',
        status: contextQuality.status,
        blockers: contextQuality.blockers ?? [],
      });
      return;
    }
    const conversationIntelligence = deriveConversationIntelligence(suggestionContext);
    const conversationIntelligenceMessages =
      buildConversationIntelligenceMessages(conversationIntelligence);
    const hasSellerDraft = !!suggestionContext?.customInstruction?.trim();
    const mediaMessage = buildMediaAttachmentContextMessage(body.mediaAttachments);
    const mediaInputs = normalizeMediaAttachmentsForOpenAI(body.mediaAttachments);
    const [trainingRows, responseMemories] = await Promise.all([
      loadSuggestionTraining(user.id),
      loadRelevantResponseMemories({ userId: user.id, context: suggestionContext }),
    ]);
    const visibleContextMessages = buildSuggestionVisibleContextMessages(suggestionContext);

    let analysisRes: ProviderResponse | null = null;
    let suggestionPlan = fallbackSuggestionPlan(suggestionContext);
    try {
      const analysisMessages = [
        ...(mediaMessage ? [mediaMessage] : []),
        ...conversationIntelligenceMessages,
        ...buildSuggestionAnalysisMessages({
          storeName: user.storeName,
          tone,
          length,
          context: suggestionContext,
        }),
      ];
      if (providerId === 'openai') {
        analysisRes = await callOpenAIWithMediaFallback({
          apiKey,
          model,
          messages: analysisMessages,
          imageInputs: mediaInputs,
          maxOutputTokens: SUGGEST_ANALYSIS_MAX_OUTPUT_TOKENS,
          jsonMode: true,
          reasoningEffort: 'medium',
          signal: providerTimeoutSignal(),
        }, { buyerId: body.buyerId, stage: 'suggest-analysis' });
      } else {
        analysisRes = await callAnthropic({ apiKey, model, messages: analysisMessages });
      }
      suggestionPlan = parseSuggestionPlan(analysisRes.content);
    } catch (err) {
      logger.warn(
        {
          err,
          buyerId: body.buyerId,
          heuristicIntent: suggestionContext?.intent,
          fallbackAction: suggestionPlan.action,
        },
        'suggest: analysis plan failed; using deterministic fallback plan',
      );
    }
    suggestionPlan = coerceSuggestionPlanFromContext(suggestionPlan, suggestionContext);
    suggestionPlan = applyConversationIntelligenceToPlan(
      suggestionPlan,
      conversationIntelligence,
    ) as SuggestionPlan;
    const skipLearnedExamples =
      hasSellerDraft || shouldSkipLearnedExamplesForPlan(suggestionPlan, conversationIntelligence);
    const contextualMemoryMessages = skipLearnedExamples
      ? []
      : buildResponseMemoryMessages(responseMemories);
    const trainingMessages = skipLearnedExamples
      ? []
      : buildSuggestionTrainingMessages(trainingRows, suggestionContext);

    const assembled: ChatMessage[] = [
      { role: 'system', content: systemPrompt },
      ...(mediaMessage ? [mediaMessage] : []),
      ...visibleContextMessages,
      ...conversationIntelligenceMessages,
      ...contextualMemoryMessages,
      ...trainingMessages,
      buildPlanConditioningMessage(suggestionPlan),
      ...buildDraftPreservationMessages(suggestionContext),
      ...incoming,
    ];

    let providerRes: ProviderResponse;
    let writerRes: ProviderResponse | null = null;
    let repairRes: ProviderResponse | null = null;
    let usedDeterministicFallback = false;
    const useDeterministicGuardrailFirst = shouldUseDeterministicGuardrailFirst({
      plan: suggestionPlan,
      intelligence: conversationIntelligence,
      hasSellerDraft,
    });

    if (useDeterministicGuardrailFirst) {
      providerRes = {
        content: buildDeterministicSuggestionPayload({
          plan: suggestionPlan,
          context: suggestionContext,
          requestedStanceKeys,
        }),
        model,
        usage: {
          prompt_tokens: 0,
          completion_tokens: 0,
          total_tokens: 0,
          completion_tokens_details: { reasoning_tokens: 0 },
        },
        finishReason: 'deterministic_guardrail',
      };
      usedDeterministicFallback = true;
      logger.info(
        {
          buyerId: body.buyerId,
          action: suggestionPlan.action,
          signals: conversationIntelligence.signals,
        },
        'suggest: using deterministic guardrail before writer call',
      );
    } else {
      try {
        // Fast-path provider call: cap output tokens, force JSON mode for OpenAI
        // (the buildBatchPromptMessages prompt already asks for JSON anyway).
        if (providerId === 'openai') {
          providerRes = await callOpenAI({
            apiKey,
            model,
            messages: assembled,
            maxOutputTokens: SUGGEST_MAX_OUTPUT_TOKENS,
            jsonMode: true,
            reasoningEffort: 'low',
            signal: providerTimeoutSignal(),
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
              signal: providerTimeoutSignal(),
            });
          }
        } else {
          providerRes = await callAnthropic({ apiKey, model, messages: assembled });
        }
        writerRes = providerRes;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'erro no provedor';
        const status = (err as { status?: number }).status;
        res.status(status && status >= 400 && status < 600 ? status : 400).json({
          error: 'provider_error',
          detail: message,
        });
        return;
      }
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

    let suggestionValidation: SuggestionValidationResult = validateSuggestionPayload({
      raw: providerRes.content,
      plan: suggestionPlan,
      context: suggestionContext,
      requestedStanceKeys,
    });

    if (!suggestionValidation.ok) {
      logger.warn(
        {
          buyerId: body.buyerId,
          action: suggestionPlan.action,
          issues: suggestionValidation.issues,
        },
        'suggest: final suggestions failed quality validation; requesting repair',
      );

      const repairMessages: ChatMessage[] = [
        ...assembled,
        {
          role: 'assistant',
          content: providerRes.content.slice(0, 3_500),
        },
        {
          role: 'user',
          content: buildSuggestionRepairPrompt({
            plan: suggestionPlan,
            validation: suggestionValidation,
            requestedStanceKeys,
          }),
        },
      ];

      try {
        if (providerId === 'openai') {
          repairRes = await callOpenAI({
            apiKey,
            model,
            messages: repairMessages,
            maxOutputTokens: SUGGEST_RETRY_MAX_OUTPUT_TOKENS,
            jsonMode: true,
            reasoningEffort: 'medium',
            signal: providerTimeoutSignal(),
          });
        } else {
          repairRes = await callAnthropic({ apiKey, model, messages: repairMessages });
        }

        if (repairRes.content.trim()) {
          const repairValidation = validateSuggestionPayload({
            raw: repairRes.content,
            plan: suggestionPlan,
            context: suggestionContext,
            requestedStanceKeys,
          });
          if (
            repairValidation.ok ||
            repairValidation.issues.length <= suggestionValidation.issues.length
          ) {
            providerRes = repairRes;
            suggestionValidation = repairValidation;
          }
        }
      } catch (err) {
        logger.warn(
          {
            err,
            buyerId: body.buyerId,
            action: suggestionPlan.action,
          },
          'suggest: quality repair call failed',
        );
      }

      if (hasSevereSuggestionIssues(suggestionValidation)) {
        const fallbackContent = buildDeterministicSuggestionPayload({
          plan: suggestionPlan,
          context: suggestionContext,
          requestedStanceKeys,
        });
        providerRes = {
          ...providerRes,
          content: fallbackContent,
        };
        usedDeterministicFallback = true;
        suggestionValidation = validateSuggestionPayload({
          raw: providerRes.content,
          plan: suggestionPlan,
          context: suggestionContext,
          requestedStanceKeys,
        });
        logger.warn(
          {
            buyerId: body.buyerId,
            action: suggestionPlan.action,
            issues: suggestionValidation.issues,
          },
          'suggest: using deterministic safe fallback after failed repair',
        );
      }
    }

    // Compute and persist credits before returning the payload. Earlier this
    // route used a fire-and-forget debit for latency, but that made billing
    // depend on the serverless runtime staying alive after `res.json()`.
    // One synchronous UPDATE is cheaper than a support ticket about lost or
    // inconsistent credits, and keeps the UI count honest.
    let creditsUsed = 0;
    let creditsRemaining = user.credits;
    if (!usedByok) {
      const totalUsage = combineProviderUsage(analysisRes, writerRes, repairRes);
      creditsUsed = calculateCreditCost(providerId, totalUsage, providerRes.model);
      if (creditsUsed > 0) {
        try {
          const [updatedUser] = await db
            .update(users)
            .set({ credits: decrementCreditsSql(creditsUsed), updatedAt: new Date() })
            .where(eq(users.id, user.id))
            .returning({ credits: users.credits });
          creditsRemaining = updatedUser?.credits ?? Math.max(0, user.credits - creditsUsed);
        } catch (err) {
          logger.error({ err, userId: user.id, creditsUsed }, 'suggest: credit debit failed');
          res.status(503).json({
            error: 'credit_debit_failed',
            detail: 'Não foi possível atualizar seus créditos. Tente gerar novamente.',
          });
          return;
        }
      }
    }

    // We mint a synthetic id for the assistant batch — the suggestion isn't
    // persisted as a row (the seller hasn't sent it yet). When the seller
    // accepts/edits via /conversations/:buyerId/feedback we'll create the
    // real row there.
    const transientId = `sugg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

    const responsePayload: {
      id: string;
      content: string;
      model: string;
      creditsUsed: number;
      creditsRemaining: number;
      usedByok: boolean;
      latencyMs: number;
      analysisPlan?: SuggestionPlan;
      conversationIntelligence?: ConversationIntelligenceState;
      quality?: SuggestionResponseQuality;
    } & SuggestResponseContractFields = {
      id: transientId,
      content: providerRes.content,
      model: providerRes.model,
      creditsUsed,
      creditsRemaining,
      usedByok,
      latencyMs: Date.now() - startedAt,
      ...suggestResponseContractFields(),
    };

    if (shouldExposeSuggestionDebug(user)) {
      responsePayload.analysisPlan = suggestionPlan;
      responsePayload.conversationIntelligence = conversationIntelligence;
      responsePayload.quality = {
        ok: suggestionValidation.ok,
        issues: suggestionValidation.issues,
        repaired: !!repairRes,
        deterministicFallback: usedDeterministicFallback,
      };
    }

    const persistedReplayId = await persistSuggestionGeneration({
      userId: user.id,
      buyerId: body.buyerId,
      idempotencyKey,
      content: responsePayload.content,
      providerModel: responsePayload.model,
      usedByok: responsePayload.usedByok,
      creditsUsed: responsePayload.creditsUsed,
      latencyMs: responsePayload.latencyMs,
      ...(suggestionPlan ? { analysisPlan: suggestionPlan } : {}),
      conversationIntelligence,
      quality: {
        ok: suggestionValidation.ok,
        issues: suggestionValidation.issues,
        repaired: !!repairRes,
        deterministicFallback: usedDeterministicFallback,
      },
    });
    if (persistedReplayId) {
      responsePayload.id = persistedReplayId;
    }

    res.json(responsePayload);

    // ------ POST-RESPONSE notifications (fire-and-forget) -----------------
    if (!usedByok && creditsUsed > 0) {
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
