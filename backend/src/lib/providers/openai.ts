/**
 * Direct fetch client for OpenAI Chat Completions.
 * Ported from backend-stub/src/lib/providers/openai.ts.
 */

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ProviderUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

export interface ProviderResponse {
  content: string;
  model: string;
  usage: ProviderUsage;
}

export interface CallOpenAIParams {
  apiKey: string;
  model?: string;
  messages: ChatMessage[];
  /**
   * Cap output tokens. For batch-of-3 suggestions ~600 tokens is plenty
   * (~80 words * 3 stances * 2.5 tok/word). Letting the model run unbounded
   * adds 1-2s of useless tail latency.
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
}

const DEFAULT_MODEL = 'gpt-5-nano';
const ENDPOINT = 'https://api.openai.com/v1/chat/completions';

export async function callOpenAI(params: CallOpenAIParams): Promise<ProviderResponse> {
  const model = params.model ?? DEFAULT_MODEL;

  const requestBody: Record<string, unknown> = {
    model,
    messages: params.messages,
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

  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${params.apiKey}`,
    },
    body: JSON.stringify(requestBody),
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
    choices?: Array<{ message?: { content?: string } }>;
    usage?: Partial<ProviderUsage>;
  };

  const content = responseBody.choices?.[0]?.message?.content ?? '';
  const usage: ProviderUsage = {
    prompt_tokens: responseBody.usage?.prompt_tokens ?? 0,
    completion_tokens: responseBody.usage?.completion_tokens ?? 0,
    total_tokens: responseBody.usage?.total_tokens ?? 0,
  };

  return {
    content,
    model: responseBody.model ?? model,
    usage,
  };
}

export const OPENAI_DEFAULT_MODEL = DEFAULT_MODEL;
