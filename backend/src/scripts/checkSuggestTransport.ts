import { normalizeSuggestRequestBody } from '../lib/chatSuggestTransport.js';

const limits = {
  maxMessages: 50,
  maxMessageChars: 12_000,
  maxTotalMessageChars: 80_000,
  maxContextMessageChars: 2_000,
};

const longMessage = 'mensagem longa '.repeat(2_000);
const oversizedPayload = {
  buyerId: `buyer-${'x'.repeat(220)}`,
  messages: Array.from({ length: 62 }, (_, index) => ({
    role: index % 2 === 0 ? 'user' : 'assistant',
    content: `${index}: ${longMessage}`,
  })),
  suggestionContext: {
    customInstruction: 'rascunho '.repeat(120),
    messages: Array.from({ length: 16 }, (_, index) => ({
      role: index % 2 === 0 ? 'user' : 'assistant',
      content: `${index}: ${longMessage}`,
    })),
    order: {
      status: 'em andamento',
      item: {
        title: 'Produto '.repeat(80),
        variant: 'Cinza '.repeat(80),
        sku: 'SKU-'.repeat(80),
        price: 'R$ 10,00'.repeat(20),
      },
      facts: Array.from({ length: 20 }, (_, index) => `fato-${index} ${longMessage}`),
    },
    contextSnapshot: {
      id: 'snapshot-1',
      lastBuyerMessage: {
        text: longMessage,
        productTitle: 'Produto '.repeat(80),
      },
      currentBuyerTurn: {
        text: longMessage,
      },
      warnings: Array.from({ length: 12 }, (_, index) => `warning-${index} ${longMessage}`),
      quality: {
        status: 'ready',
        blockers: Array.from({ length: 16 }, (_, index) => `blocker-${index}`),
        warnings: Array.from({ length: 16 }, (_, index) => `quality-${index} ${longMessage}`),
        summary: longMessage,
      },
    },
  },
};

const normalized = normalizeSuggestRequestBody(oversizedPayload, limits) as typeof oversizedPayload;

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message);
}

assert(normalized.buyerId.length <= 160, 'buyerId should be clamped to backend limit');
assert(normalized.messages.length <= limits.maxMessages, 'messages should be clamped to backend count');
assert(
  normalized.messages.every((message) => message.content.length <= limits.maxMessageChars),
  'message content should be clamped to backend limit',
);
assert(
  normalized.messages.reduce((sum, message) => sum + message.content.length, 0) <=
    limits.maxTotalMessageChars,
  'message total should be clamped to backend total',
);
assert(
  normalized.suggestionContext.customInstruction.length <= 500,
  'custom instruction should be clamped',
);
assert(
  normalized.suggestionContext.messages.length <= 10,
  'suggestion context messages should be clamped to backend count',
);
assert(
  normalized.suggestionContext.messages.every(
    (message) => message.content.length <= limits.maxContextMessageChars,
  ),
  'suggestion context message text should be clamped',
);
assert(
  normalized.suggestionContext.order.facts.length <= 12,
  'order facts should be clamped to backend count',
);
assert(
  normalized.suggestionContext.order.facts.every((fact) => fact.length <= 220),
  'order facts should be clamped to backend text limit',
);
assert(
  normalized.suggestionContext.contextSnapshot.warnings.length <= 8,
  'snapshot warnings should be clamped',
);
assert(
  normalized.suggestionContext.contextSnapshot.quality.warnings.length <= 12,
  'quality warnings should be clamped',
);

console.log('Suggest transport normalization checks passed');
