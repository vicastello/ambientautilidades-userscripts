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
}

const DEFAULT_MODEL = 'gpt-5-nano';
const ENDPOINT = 'https://api.openai.com/v1/chat/completions';

export async function callOpenAI(params: CallOpenAIParams): Promise<ProviderResponse> {
  const model = params.model ?? DEFAULT_MODEL;

  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${params.apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages: params.messages,
    }),
  });

  if (!res.ok) {
    let detail = `openai http ${res.status}`;
    try {
      const body = (await res.json()) as { error?: { message?: string } };
      if (body?.error?.message) {
        detail = body.error.message;
      }
    } catch {
      // non-JSON body; keep default detail
    }
    const err = new Error(detail) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }

  const body = (await res.json()) as {
    model?: string;
    choices?: Array<{ message?: { content?: string } }>;
    usage?: Partial<ProviderUsage>;
  };

  const content = body.choices?.[0]?.message?.content ?? '';
  const usage: ProviderUsage = {
    prompt_tokens: body.usage?.prompt_tokens ?? 0,
    completion_tokens: body.usage?.completion_tokens ?? 0,
    total_tokens: body.usage?.total_tokens ?? 0,
  };

  return {
    content,
    model: body.model ?? model,
    usage,
  };
}

export const OPENAI_DEFAULT_MODEL = DEFAULT_MODEL;
