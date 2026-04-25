import type { ChatMessage, ProviderResponse, ProviderUsage } from './openai.js';

/**
 * Direct fetch client for Anthropic Messages API.
 * Ported from backend-stub/src/lib/providers/anthropic.ts.
 */

export interface CallAnthropicParams {
  apiKey: string;
  model?: string;
  messages: ChatMessage[];
}

const DEFAULT_MODEL = 'claude-haiku-4-5-20251001';
const ENDPOINT = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';
const DEFAULT_MAX_TOKENS = 1024;

export async function callAnthropic(params: CallAnthropicParams): Promise<ProviderResponse> {
  const model = params.model ?? DEFAULT_MODEL;

  // Anthropic keeps the system prompt outside the messages array.
  const systemMessages = params.messages.filter((m) => m.role === 'system');
  const conversation = params.messages.filter((m) => m.role !== 'system');
  const systemPrompt = systemMessages.map((m) => m.content).join('\n\n');

  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': params.apiKey,
      'anthropic-version': ANTHROPIC_VERSION,
    },
    body: JSON.stringify({
      model,
      max_tokens: DEFAULT_MAX_TOKENS,
      system: systemPrompt || undefined,
      messages: conversation.map((m) => ({
        role: m.role,
        content: m.content,
      })),
    }),
  });

  if (!res.ok) {
    let detail = `anthropic http ${res.status}`;
    try {
      const body = (await res.json()) as { error?: { message?: string } };
      if (body?.error?.message) {
        detail = body.error.message;
      }
    } catch {
      // ignore non-JSON body
    }
    const err = new Error(detail) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }

  const body = (await res.json()) as {
    model?: string;
    content?: Array<{ type?: string; text?: string }>;
    usage?: { input_tokens?: number; output_tokens?: number };
  };

  const content =
    body.content
      ?.filter((block) => block.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text)
      .join('\n') ?? '';

  const promptTokens = body.usage?.input_tokens ?? 0;
  const completionTokens = body.usage?.output_tokens ?? 0;
  const usage: ProviderUsage = {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: promptTokens + completionTokens,
  };

  return {
    content,
    model: body.model ?? model,
    usage,
  };
}

export const ANTHROPIC_DEFAULT_MODEL = DEFAULT_MODEL;
export type { ChatMessage, ProviderResponse, ProviderUsage };
