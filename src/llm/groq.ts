import { LlmError, classifyStatus, withRetry } from './errors.js';
import type { ChatMessage, ChatPart, FunctionCallPart, GenerateRequest, LlmClient, LlmResponse } from './types.js';

export const GROQ_DEFAULT_MODEL = 'openai/gpt-oss-120b';
const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';

/** Same as Gemini: caps cost when the model is coaxed into writing at length. */
const MAX_COMPLETION_TOKENS = 1024;

export interface GroqClientOptions {
  apiKey: string;
  model: string;
  fetch?: typeof fetch;
  retryAttempts?: number;
  retryBaseDelayMs?: number;
  timeoutMs?: number;
}

interface OpenAiToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

type OpenAiMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: OpenAiToolCall[] }
  | { role: 'tool'; tool_call_id: string; name: string; content: string };

interface CompletionResponse {
  choices?: Array<{ message?: { content?: string | null; tool_calls?: OpenAiToolCall[] } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

/** Groq client using the OpenAI-compatible chat completions endpoint. */
export class GroqClient implements LlmClient {
  private readonly fetchFn: typeof fetch;
  private readonly retryAttempts: number;
  private readonly retryBaseDelayMs: number;
  private readonly timeoutMs: number;

  constructor(private readonly opts: GroqClientOptions) {
    this.fetchFn = opts.fetch ?? globalThis.fetch;
    this.retryAttempts = opts.retryAttempts ?? 3;
    this.retryBaseDelayMs = opts.retryBaseDelayMs ?? 1000;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
  }

  async generate(request: GenerateRequest): Promise<LlmResponse> {
    const data = await withRetry(() => this.callApi(request), {
      attempts: this.retryAttempts,
      baseDelayMs: this.retryBaseDelayMs,
    });

    const message = data.choices?.[0]?.message ?? {};
    const functionCalls: FunctionCallPart[] = (message.tool_calls ?? []).map((call) => ({
      name: call.function.name,
      args: parseArgs(call.function.arguments),
      id: call.id,
    }));
    const text = message.content?.trim() || undefined;

    const parts: ChatPart[] = [];
    if (text) parts.push({ text });
    for (const call of functionCalls) parts.push({ functionCall: { ...call } });

    return {
      message: { role: 'model', parts },
      text,
      functionCalls,
      usage: {
        inputTokens: data.usage?.prompt_tokens ?? 0,
        outputTokens: data.usage?.completion_tokens ?? 0,
      },
    };
  }

  private async callApi(request: GenerateRequest): Promise<CompletionResponse> {
    let res: Response;
    try {
      res = await this.fetchFn(GROQ_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.opts.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: this.opts.model,
          messages: toOpenAiMessages(request),
          tools: request.tools.map((tool) => ({ type: 'function', function: tool })),
          max_completion_tokens: MAX_COMPLETION_TOKENS,
          reasoning_effort: 'low',
          include_reasoning: false,
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      // Network failures and timeouts are treated as transient.
      throw new LlmError(`Could not reach Groq: ${String(error)}`, 'unavailable', { cause: error });
    }

    const body = await res.text();
    if (!res.ok) {
      const detail = this.redact(errorMessage(body));
      throw new LlmError(`Groq API error ${res.status}: ${detail}`, classifyStatus(res.status));
    }
    try {
      return JSON.parse(body) as CompletionResponse;
    } catch {
      throw new LlmError('Groq response is not JSON', 'unavailable');
    }
  }

  private redact(text: string): string {
    return text.split(this.opts.apiKey).join('***');
  }
}

function toOpenAiMessages(request: GenerateRequest): OpenAiMessage[] {
  const out: OpenAiMessage[] = [{ role: 'system', content: request.system }];
  for (const message of request.messages) out.push(...convert(message));
  return out;
}

function convert(message: ChatMessage): OpenAiMessage[] {
  const text = message.parts
    .map((p) => p.text)
    .filter((t): t is string => typeof t === 'string')
    .join('');

  if (message.role === 'model') {
    const toolCalls = message.parts
      .filter((p) => p.functionCall)
      .map((p) => ({
        id: p.functionCall!.id ?? '',
        type: 'function' as const,
        function: { name: p.functionCall!.name ?? '', arguments: JSON.stringify(p.functionCall!.args ?? {}) },
      }));
    return [{ role: 'assistant', content: text || null, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) }];
  }

  const out: OpenAiMessage[] = [];
  for (const part of message.parts) {
    if (part.functionResponse) {
      out.push({
        role: 'tool',
        tool_call_id: part.functionResponse.id ?? '',
        name: part.functionResponse.name,
        content: JSON.stringify(part.functionResponse.response),
      });
    }
  }
  if (text) out.push({ role: 'user', content: text });
  return out;
}

function parseArgs(raw: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function errorMessage(body: string): string {
  try {
    const parsed = JSON.parse(body) as { error?: { message?: unknown } };
    if (typeof parsed.error?.message === 'string') return parsed.error.message;
  } catch {
    // not JSON
  }
  return body.slice(0, 200);
}
