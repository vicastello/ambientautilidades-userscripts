/**
 * Direct fetch client for OpenAI Chat Completions.
 * Ported from backend-stub/src/lib/providers/openai.ts.
 */

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface OpenAIImageInput {
  url: string;
  detail?: 'low' | 'high' | 'auto';
}

export interface ProviderUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  completion_tokens_details?: {
    reasoning_tokens?: number;
  };
}

export interface ProviderResponse {
  content: string;
  model: string;
  usage: ProviderUsage;
  finishReason?: string | null;
}

export type ReasoningEffort =
  | 'none'
  | 'minimal'
  | 'low'
  | 'medium'
  | 'high'
  | 'xhigh';

export interface CallOpenAIParams {
  apiKey: string;
  model?: string;
  messages: ChatMessage[];
  /**
   * Optional visual inputs appended to the last user message. The backend
   * only receives short-lived Shopee media URLs or bounded data URLs from the
   * extension; it never persists these images.
   */
  imageInputs?: OpenAIImageInput[];
  /**
   * Cap output tokens. For GPT-5 models this includes invisible reasoning
   * tokens, so latency-sensitive calls should pair this with low reasoning
   * effort.
   */
  maxOutputTokens?: number;
  /**
   * If true, ask OpenAI for `response_format: json_object` so the model
   * doesn't waste tokens debating markdown fences and we can parse without
   * regex tolerance. Only set when the prompt explicitly asks for JSON.
   */
  jsonMode?: boolean;
  /**
   * Sampling temperature. Defaults to OpenAI's 1.0; a lower value is faster
   * for deterministic JSON-shaped outputs (server picks tokens with less
   * branching).
   */
  temperature?: number;
  /**
   * GPT-5/o-series spend part of max_completion_tokens on invisible
   * reasoning. Use low on latency-sensitive JSON tasks so the model leaves
   * room for visible output without rejecting newer effort enums.
   */
  reasoningEffort?: ReasoningEffort;
  signal?: AbortSignal;
}

const DEFAULT_MODEL = 'gpt-5.4-mini';
const ENDPOINT = 'https://api.openai.com/v1/chat/completions';

type OpenAIMessageContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: 'low' | 'high' | 'auto' } };

type OpenAIMessage = {
  role: ChatMessage['role'];
  content: string | OpenAIMessageContentPart[];
};

function providerModelId(model: string): string {
  const normalized = model.toLowerCase();
  return normalized.startsWith('ft:') ? normalized.slice(3) : normalized;
}

function supportsReasoningEffort(model: string): boolean {
  return /^(gpt-5|o\d|o-)/i.test(providerModelId(model));
}

export function normalizeReasoningEffort(
  model: string,
  effort?: ReasoningEffort,
): ReasoningEffort | undefined {
  if (!effort || !supportsReasoningEffort(model)) return undefined;
  const normalized = providerModelId(model);
  if (effort === 'minimal' && /^gpt-5\.[45](?:-|$)/i.test(normalized)) {
    return 'low';
  }
  return effort;
}

export async function callOpenAI(params: CallOpenAIParams): Promise<ProviderResponse> {
  const model = params.model ?? DEFAULT_MODEL;
  const messages = appendImageInputs(params.messages, params.imageInputs);

  const requestBody: Record<string, unknown> = {
    model,
    messages,
  };
  if (params.maxOutputTokens && params.maxOutputTokens > 0) {
    // gpt-5* / gpt-4.1* / o-series expect `max_completion_tokens` and
    // REJECT requests that include `max_tokens`. Older models (gpt-4,
    // gpt-3.5*) accept the legacy `max_tokens`. Pick one based on model.
    const usesNewParam = /^(gpt-5|gpt-4\.1|o\d|o-)/i.test(model);
    if (usesNewParam) {
      requestBody.max_completion_tokens = params.maxOutputTokens;
    } else {
      requestBody.max_tokens = params.maxOutputTokens;
    }
  }
  if (params.jsonMode) {
    requestBody.response_format = { type: 'json_object' };
  }
  if (typeof params.temperature === 'number') {
    requestBody.temperature = params.temperature;
  }
  const reasoningEffort = normalizeReasoningEffort(model, params.reasoningEffort);
  if (reasoningEffort) {
    requestBody.reasoning_effort = reasoningEffort;
  }

  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${params.apiKey}`,
    },
    body: JSON.stringify(requestBody),
    signal: params.signal,
  });

  if (!res.ok) {
    let detail = `openai http ${res.status}`;
    try {
      const errorBody = (await res.json()) as { error?: { message?: string } };
      if (errorBody?.error?.message) {
        detail = errorBody.error.message;
      }
    } catch {
      // non-JSON body; keep default detail
    }
    const err = new Error(detail) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }

  const responseBody = (await res.json()) as {
    model?: string;
    choices?: Array<{
      finish_reason?: string | null;
      message?: { content?: string };
    }>;
    usage?: Partial<ProviderUsage> & {
      completion_tokens_details?: {
        reasoning_tokens?: number;
      };
    };
  };

  const content = responseBody.choices?.[0]?.message?.content ?? '';
  const usage: ProviderUsage = {
    prompt_tokens: responseBody.usage?.prompt_tokens ?? 0,
    completion_tokens: responseBody.usage?.completion_tokens ?? 0,
    total_tokens: responseBody.usage?.total_tokens ?? 0,
    completion_tokens_details: responseBody.usage?.completion_tokens_details,
  };

  return {
    content,
    model: responseBody.model ?? model,
    usage,
    finishReason: responseBody.choices?.[0]?.finish_reason ?? null,
  };
}

function appendImageInputs(
  messages: ChatMessage[],
  imageInputs: OpenAIImageInput[] | undefined,
): OpenAIMessage[] {
  const safeImages = (imageInputs ?? [])
    .filter((input) => /^https?:\/\//i.test(input.url) || /^data:image\//i.test(input.url))
    .slice(0, 2);
  if (safeImages.length === 0) return messages;

  const out: OpenAIMessage[] = messages.map((message) => ({ ...message }));
  let targetIndex = -1;
  for (let i = out.length - 1; i >= 0; i -= 1) {
    if (out[i]?.role === 'user') {
      targetIndex = i;
      break;
    }
  }
  if (targetIndex < 0) {
    out.push({
      role: 'user',
      content: 'Analise os anexos visuais enviados pelo comprador e use apenas sinais objetivos.',
    });
    targetIndex = out.length - 1;
  }

  const target = out[targetIndex];
  const currentText = typeof target.content === 'string' ? target.content : '';
  target.content = [
    {
      type: 'text',
      text: [
        currentText,
        '',
        'ANEXOS VISUAIS: analise somente sinais objetivos e explícitos. Se não der para ver com clareza, diga que a mídia foi recebida e use o relato/contexto; não invente detalhes.',
      ]
        .filter(Boolean)
        .join('\n'),
    },
    ...safeImages.map(
      (input): OpenAIMessageContentPart => ({
        type: 'image_url',
        image_url: {
          url: input.url,
          detail: input.detail ?? 'low',
        },
      }),
    ),
  ];

  return out;
}

export const OPENAI_DEFAULT_MODEL = DEFAULT_MODEL;
