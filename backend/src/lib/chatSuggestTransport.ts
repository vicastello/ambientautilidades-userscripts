type UnknownRecord = Record<string, unknown>;

export type SuggestTransportLimits = {
  maxMessages: number;
  maxMessageChars: number;
  maxTotalMessageChars: number;
  maxContextMessageChars: number;
};

function isRecord(value: unknown): value is UnknownRecord {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function compactWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function truncateText(value: unknown, max: number): unknown {
  if (typeof value !== 'string' || value.length <= max) return value;
  if (max <= 40) return value.slice(0, max);
  const marker = '\n...[contexto encurtado pela API]...\n';
  const available = Math.max(0, max - marker.length);
  const head = Math.ceil(available * 0.62);
  const tail = available - head;
  return `${value.slice(0, head)}${marker}${value.slice(value.length - tail)}`;
}

function truncateField(
  target: UnknownRecord,
  key: string,
  max: number,
): UnknownRecord {
  if (key in target) {
    target[key] = truncateText(target[key], max);
  }
  return target;
}

function normalizeStringArray(value: unknown, maxItems: number, maxChars: number): unknown {
  if (!Array.isArray(value)) return value;
  return value
    .slice(0, maxItems)
    .map((item) => truncateText(item, maxChars));
}

function normalizeContextMessages(
  value: unknown,
  limits: SuggestTransportLimits,
): unknown {
  if (!Array.isArray(value)) return value;
  return value
    .slice(-10)
    .map((message) => {
      if (!isRecord(message)) return message;
      return truncateField({ ...message }, 'content', limits.maxContextMessageChars);
    });
}

function normalizeSuggestionContext(
  value: unknown,
  limits: SuggestTransportLimits,
): unknown {
  if (!isRecord(value)) return value;
  const context: UnknownRecord = { ...value };

  truncateField(context, 'conversationKey', 1000);
  truncateField(context, 'customInstruction', 500);
  truncateField(context, 'selectedStance', 120);
  context.messages = normalizeContextMessages(context.messages, limits);

  if (isRecord(context.product)) {
    context.product = truncateField(
      truncateField({ ...context.product }, 'title', 240),
      'desc',
      320,
    );
  }

  if (isRecord(context.order)) {
    const order: UnknownRecord = { ...context.order };
    truncateField(order, 'status', 80);
    order.facts = normalizeStringArray(order.facts, 12, 220);
    if (isRecord(order.item)) {
      const item: UnknownRecord = { ...order.item };
      truncateField(item, 'title', 240);
      truncateField(item, 'variant', 120);
      truncateField(item, 'sku', 80);
      truncateField(item, 'price', 60);
      order.item = item;
    }
    context.order = order;
  }

  if (isRecord(context.contextSnapshot)) {
    const snapshot: UnknownRecord = { ...context.contextSnapshot };
    truncateField(snapshot, 'id', 120);

    if (isRecord(snapshot.lastBuyerMessage)) {
      snapshot.lastBuyerMessage = truncateField(
        truncateField({ ...snapshot.lastBuyerMessage }, 'text', 500),
        'productTitle',
        240,
      );
    }

    if (isRecord(snapshot.currentBuyerTurn)) {
      snapshot.currentBuyerTurn = truncateField(
        { ...snapshot.currentBuyerTurn },
        'text',
        700,
      );
    }

    if (isRecord(snapshot.subject)) {
      snapshot.subject = truncateField({ ...snapshot.subject }, 'title', 240);
    }

    if (isRecord(snapshot.sources)) {
      const sources: UnknownRecord = { ...snapshot.sources };
      truncateField(sources, 'activeProductTitle', 240);
      truncateField(sources, 'recentSubjectTitle', 240);
      truncateField(sources, 'orderItemTitle', 240);
      truncateField(sources, 'orderStatus', 80);
      truncateField(sources, 'orderId', 80);
      snapshot.sources = sources;
    }

    snapshot.warnings = normalizeStringArray(snapshot.warnings, 8, 240);
    if (isRecord(snapshot.quality)) {
      const quality: UnknownRecord = { ...snapshot.quality };
      quality.blockers = normalizeStringArray(quality.blockers, 12, 80);
      quality.warnings = normalizeStringArray(quality.warnings, 12, 120);
      truncateField(quality, 'summary', 240);
      snapshot.quality = quality;
    }

    context.contextSnapshot = snapshot;
  }

  return context;
}

function normalizeMessages(value: unknown, limits: SuggestTransportLimits): unknown {
  if (!Array.isArray(value)) return value;

  const systemMessages = value
    .filter((message) => isRecord(message) && message.role === 'system')
    .slice(0, 4);
  const tailMessages = value.slice(-limits.maxMessages);
  const selected = [...systemMessages, ...tailMessages].filter(
    (message, index, arr) => arr.indexOf(message) === index,
  ).slice(-limits.maxMessages);

  const messages = selected.map((message) => {
    if (!isRecord(message)) return message;
    return truncateField({ ...message }, 'content', limits.maxMessageChars);
  });

  let totalChars = messages.reduce((sum, message) => {
    if (!isRecord(message) || typeof message.content !== 'string') return sum;
    return sum + message.content.length;
  }, 0);

  for (let index = 0; totalChars > limits.maxTotalMessageChars && index < messages.length; index += 1) {
    const message = messages[index];
    if (!isRecord(message) || typeof message.content !== 'string') continue;
    const excess = totalChars - limits.maxTotalMessageChars;
    const nextMax = Math.max(500, message.content.length - excess);
    const nextContent = truncateText(message.content, nextMax);
    if (typeof nextContent !== 'string') continue;
    totalChars -= message.content.length - nextContent.length;
    message.content = nextContent;
  }

  return messages;
}

export function normalizeSuggestRequestBody(
  raw: unknown,
  limits: SuggestTransportLimits,
): unknown {
  if (!isRecord(raw)) return raw;
  const body: UnknownRecord = { ...raw };

  body.buyerId =
    typeof body.buyerId === 'string'
      ? compactWhitespace(body.buyerId).slice(0, 160)
      : body.buyerId;
  body.messages = normalizeMessages(body.messages, limits);
  body.suggestionContext = normalizeSuggestionContext(body.suggestionContext, limits);

  return body;
}
