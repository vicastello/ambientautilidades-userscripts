import type { Message } from '../db/schema.js';

export const DEFAULT_FINE_TUNE_BASE_MODEL = 'gpt-4.1-nano-2025-04-14';

type FineTuneRole = 'system' | 'user' | 'assistant';

export interface FineTuneMessage {
  role: FineTuneRole;
  content: string;
}

export interface FineTuneJsonlExample {
  messages: FineTuneMessage[];
}

export interface SuggestionTrainingContext {
  version: 1;
  source: 'shopee_seller_extension';
  conversationKey?: string;
  tone?: string;
  length?: string;
  useEmojis?: boolean;
  customInstruction?: string | null;
  intent?: string;
  selectedStance?: string;
  messages: Array<{ role: FineTuneRole; content: string }>;
  product?: {
    title?: string;
    desc?: string;
  } | null;
  order?: {
    status?: string;
    item?: {
      title?: string;
      variant?: string;
      sku?: string;
      quantity?: number;
      price?: string;
    };
    facts?: string[];
  } | null;
}

export interface FineTuneBuildResult {
  example: FineTuneJsonlExample | null;
  reason?: string;
}

interface TrainingRow {
  content: string;
  finalText: string | null;
  feedbackAction: string | null;
  metadataJson: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cleanText(value: string | undefined | null, max = 2_000): string {
  return (value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

export function redactForTraining(value: string): string {
  return value
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
    .replace(/\b(?:\+?55\s?)?(?:\(?\d{2}\)?\s?)?\d{4,5}[-\s]?\d{4}\b/g, '[telefone]')
    .replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, '[cpf]')
    .replace(/\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g, '[cnpj]')
    .replace(/\b[0-9A-Z]{10,}\b/g, '[id]');
}

function parseContextMessage(value: unknown): { role: FineTuneRole; content: string } | null {
  if (!isRecord(value)) return null;
  const role = value.role;
  const content = value.content;
  if (role !== 'system' && role !== 'user' && role !== 'assistant') return null;
  if (typeof content !== 'string' || !content.trim()) return null;
  return { role, content: cleanText(content, 1_000) };
}

export function parseSuggestionContext(metadataJson: unknown): SuggestionTrainingContext | null {
  if (!isRecord(metadataJson)) return null;
  const raw = metadataJson.suggestionContext;
  if (!isRecord(raw)) return null;
  if (raw.version !== 1 || raw.source !== 'shopee_seller_extension') return null;
  if (!Array.isArray(raw.messages)) return null;

  const contextMessages = raw.messages
    .map(parseContextMessage)
    .filter((msg): msg is { role: FineTuneRole; content: string } => Boolean(msg));
  if (contextMessages.length === 0) return null;

  const product = isRecord(raw.product)
    ? {
        title: cleanText(typeof raw.product.title === 'string' ? raw.product.title : undefined, 240),
        desc: cleanText(typeof raw.product.desc === 'string' ? raw.product.desc : undefined, 320),
      }
    : null;

  const rawOrder = isRecord(raw.order) ? raw.order : null;
  const rawItem = rawOrder && isRecord(rawOrder.item) ? rawOrder.item : null;
  const facts = Array.isArray(rawOrder?.facts)
    ? rawOrder.facts
        .filter((fact): fact is string => typeof fact === 'string')
        .map((fact) => cleanText(fact, 220))
        .filter(Boolean)
    : undefined;

  return {
    version: 1,
    source: 'shopee_seller_extension',
    conversationKey:
      typeof raw.conversationKey === 'string' ? cleanText(raw.conversationKey, 300) : undefined,
    tone: typeof raw.tone === 'string' ? cleanText(raw.tone, 40) : undefined,
    length: typeof raw.length === 'string' ? cleanText(raw.length, 40) : undefined,
    useEmojis: typeof raw.useEmojis === 'boolean' ? raw.useEmojis : undefined,
    customInstruction:
      typeof raw.customInstruction === 'string' ? cleanText(raw.customInstruction, 500) : null,
    intent: typeof raw.intent === 'string' ? cleanText(raw.intent, 80) : undefined,
    selectedStance:
      typeof raw.selectedStance === 'string' ? cleanText(raw.selectedStance, 120) : undefined,
    messages: contextMessages,
    product: product && (product.title || product.desc) ? product : null,
    order: rawOrder
      ? {
          status: typeof rawOrder.status === 'string' ? cleanText(rawOrder.status, 80) : undefined,
          item: rawItem
            ? {
                title: typeof rawItem.title === 'string' ? cleanText(rawItem.title, 240) : undefined,
                variant:
                  typeof rawItem.variant === 'string' ? cleanText(rawItem.variant, 120) : undefined,
                sku: typeof rawItem.sku === 'string' ? cleanText(rawItem.sku, 80) : undefined,
                quantity: typeof rawItem.quantity === 'number' ? rawItem.quantity : undefined,
                price: typeof rawItem.price === 'string' ? cleanText(rawItem.price, 60) : undefined,
              }
            : undefined,
          ...(facts?.length ? { facts } : {}),
        }
      : null,
  };
}

function targetText(row: TrainingRow): string | null {
  if (row.feedbackAction === 'edited') return cleanText(row.finalText, 2_000) || null;
  if (row.feedbackAction === 'accepted') return cleanText(row.content, 2_000) || null;
  return null;
}

function formatLine(label: string, value: string | undefined | null): string | null {
  const text = cleanText(value, 400);
  return text ? `${label}: ${text}` : null;
}

function formatConversation(context: SuggestionTrainingContext): string {
  return context.messages
    .map((message) => {
      const label =
        message.role === 'assistant'
          ? 'Atendente'
          : message.role === 'system'
            ? 'Sistema'
            : 'Comprador';
      return `${label}: ${redactForTraining(message.content)}`;
    })
    .join('\n');
}

function buildUserPrompt(context: SuggestionTrainingContext): string {
  const lines: string[] = [
    'Gere uma resposta para o chat do Shopee Seller usando os dados abaixo.',
    'Responda apenas a mensagem final, sem JSON, sem markdown e sem explicar regras internas.',
  ];

  const settings = [
    formatLine('Intent', context.intent),
    formatLine('Stance', context.selectedStance),
    formatLine('Tom', context.tone),
    formatLine('Tamanho', context.length),
    context.useEmojis === undefined ? null : `Emojis: ${context.useEmojis ? 'permitidos' : 'não usar'}`,
    formatLine('Instrução do vendedor', context.customInstruction),
  ].filter(Boolean);
  if (settings.length) lines.push(`Configuração:\n${settings.join('\n')}`);

  const product = [
    formatLine('Produto', context.product?.title),
    formatLine('Descrição do produto', context.product?.desc),
  ].filter(Boolean);
  if (product.length) lines.push(`Produto visível:\n${product.join('\n')}`);

  const order = [
    formatLine('Status', context.order?.status),
    formatLine('Produto comprado', context.order?.item?.title),
    formatLine('Variação/cor', context.order?.item?.variant),
    formatLine('SKU', context.order?.item?.sku),
    context.order?.item?.quantity ? `Quantidade: ${context.order.item.quantity}` : null,
    formatLine('Preço', context.order?.item?.price),
    ...(context.order?.facts ?? []).map((fact) => redactForTraining(fact)),
  ].filter(Boolean);
  if (order.length) lines.push(`Pedido visível:\n${order.join('\n')}`);

  lines.push(`Histórico recente:\n${formatConversation(context)}`);
  lines.push(
    'Regras: não invente disponibilidade, prazo, link, política ou medida; não peça confirmação de dado já visível; soe natural e específico.',
  );

  return lines.join('\n\n');
}

export function buildFineTuneExample(row: TrainingRow, storeName: string): FineTuneBuildResult {
  const context = parseSuggestionContext(row.metadataJson);
  if (!context) return { example: null, reason: 'missing_context' };

  const assistantTarget = targetText(row);
  if (!assistantTarget) return { example: null, reason: 'missing_target' };
  if (assistantTarget.length < 12) return { example: null, reason: 'target_too_short' };

  return {
    example: {
      messages: [
        {
          role: 'system',
          content: `Você é atendente humano e eficiente da loja "${redactForTraining(storeName)}" na Shopee. Responda em português do Brasil com naturalidade, precisão e próximo passo claro.`,
        },
        {
          role: 'user',
          content: buildUserPrompt(context),
        },
        {
          role: 'assistant',
          content: redactForTraining(assistantTarget),
        },
      ],
    },
  };
}

export function buildJsonl(examples: FineTuneJsonlExample[]): string {
  return examples.map((example) => JSON.stringify(example)).join('\n') + (examples.length ? '\n' : '');
}

export function buildFineTuneExampleFromMessage(
  row: Pick<Message, 'content' | 'finalText' | 'feedbackAction' | 'metadataJson'>,
  storeName: string,
): FineTuneBuildResult {
  return buildFineTuneExample(row, storeName);
}
