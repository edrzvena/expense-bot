import { describe, expect, it, vi } from 'vitest';
import { LlmError } from '../src/llm/errors.js';
import { GROQ_DEFAULT_MODEL, GroqClient } from '../src/llm/groq.js';
import type { ChatMessage, GenerateRequest } from '../src/llm/types.js';

const KEY = 'gsk_rahasia_123';

const completion = (message: Record<string, unknown>, usage = { prompt_tokens: 10, completion_tokens: 5 }) =>
  new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', ...message } }], usage }), {
    status: 200,
  });

function setup(...responses: Array<Response | Error>) {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => {
    const next = responses.shift();
    if (!next) throw new Error('fetch called more times than expected');
    if (next instanceof Error) throw next;
    return next;
  });
  const client = new GroqClient({
    apiKey: KEY,
    model: 'openai/gpt-oss-120b',
    fetch: fetch as unknown as typeof globalThis.fetch,
    retryAttempts: 2,
    retryBaseDelayMs: 0,
  });
  const body = (i = 0) => JSON.parse(String(fetch.mock.calls[i]![1]!.body));
  return { client, fetch, body };
}

const tool = {
  name: 'record_expenses',
  description: 'Catat pengeluaran',
  parameters: { type: 'object' as const, properties: { items: { type: 'array' as const } }, required: ['items'] },
};

const request = (messages: ChatMessage[] = [{ role: 'user', parts: [{ text: 'kopi 18rb' }] }]): GenerateRequest => ({
  system: 'aturan bot',
  messages,
  tools: [tool],
});

describe('GroqClient', () => {
  it('defaults to gpt-oss-120b', () => {
    expect(GROQ_DEFAULT_MODEL).toBe('openai/gpt-oss-120b');
  });

  it('sends an OpenAI-format chat completions request', async () => {
    const { client, fetch, body } = setup(completion({ content: 'oke' }));
    await client.generate(request());

    expect(fetch.mock.calls[0]![0]).toBe('https://api.groq.com/openai/v1/chat/completions');
    const init = fetch.mock.calls[0]![1]!;
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`);
    expect(body()).toEqual({
      model: 'openai/gpt-oss-120b',
      messages: [
        { role: 'system', content: 'aturan bot' },
        { role: 'user', content: 'kopi 18rb' },
      ],
      tools: [{ type: 'function', function: tool }],
      max_completion_tokens: 1024,
      reasoning_effort: 'low',
      include_reasoning: false,
    });
  });

  it('reads the reply text and token usage', async () => {
    const { client } = setup(completion({ content: '  halo  ' }, { prompt_tokens: 120, completion_tokens: 30 }));
    const res = await client.generate(request());
    expect(res.text).toBe('halo');
    expect(res.functionCalls).toEqual([]);
    expect(res.usage).toEqual({ inputTokens: 120, outputTokens: 30 });
  });

  it('an empty reply becomes undefined text', async () => {
    const { client } = setup(completion({ content: null }));
    expect((await client.generate(request())).text).toBeUndefined();
  });

  it('reads tool calls', async () => {
    const { client } = setup(
      completion({
        content: null,
        tool_calls: [
          { id: 'call_1', type: 'function', function: { name: 'record_expenses', arguments: '{"items":[1]}' } },
        ],
      }),
    );
    const res = await client.generate(request());
    expect(res.functionCalls).toEqual([{ name: 'record_expenses', args: { items: [1] }, id: 'call_1' }]);
    expect(res.message).toEqual({
      role: 'model',
      parts: [{ functionCall: { name: 'record_expenses', args: { items: [1] }, id: 'call_1' } }],
    });
  });

  it('non-object JSON arguments become empty args (validated by the tool)', async () => {
    const { client } = setup(
      completion({
        content: null,
        tool_calls: [{ id: 'c', type: 'function', function: { name: 'record_expenses', arguments: 'rusak{' } }],
      }),
    );
    expect((await client.generate(request())).functionCalls[0]!.args).toEqual({});
  });

  it('sends tool-call history back in OpenAI format', async () => {
    const { client, body } = setup(completion({ content: 'tercatat' }));
    await client.generate(
      request([
        { role: 'user', parts: [{ text: 'kopi 18rb' }] },
        {
          role: 'model',
          parts: [{ text: 'sebentar' }, { functionCall: { name: 'record_expenses', args: { items: [] }, id: 'call_1' } }],
        },
        { role: 'user', parts: [{ functionResponse: { name: 'record_expenses', response: { ok: true }, id: 'call_1' } }] },
      ]),
    );
    expect(body().messages.slice(2)).toEqual([
      {
        role: 'assistant',
        content: 'sebentar',
        tool_calls: [
          { id: 'call_1', type: 'function', function: { name: 'record_expenses', arguments: '{"items":[]}' } },
        ],
      },
      { role: 'tool', tool_call_id: 'call_1', name: 'record_expenses', content: '{"ok":true}' },
    ]);
  });

  it('HTTP 429 becomes LlmError rate_limit', async () => {
    const r = () => new Response(JSON.stringify({ error: { message: 'Rate limit reached' } }), { status: 429 });
    const { client } = setup(r(), r());
    const err = await client.generate(request()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmError);
    expect((err as LlmError).kind).toBe('rate_limit');
    expect((err as LlmError).message).toContain('Rate limit reached');
  });

  it('HTTP 400 is not retried', async () => {
    const { client, fetch } = setup(new Response('{}', { status: 400 }));
    const err = await client.generate(request()).catch((e: unknown) => e);
    expect((err as LlmError).kind).toBe('invalid_request');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('retries a transient 503 and then succeeds', async () => {
    const { client, fetch } = setup(new Response('{}', { status: 503 }), completion({ content: 'oke' }));
    expect((await client.generate(request())).text).toBe('oke');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('a network failure becomes LlmError unavailable', async () => {
    const { client } = setup(new TypeError('fetch failed'), new TypeError('fetch failed'));
    const err = await client.generate(request()).catch((e: unknown) => e);
    expect((err as LlmError).kind).toBe('unavailable');
  });

  it('the API key never appears in error messages', async () => {
    const { client } = setup(
      new Response(JSON.stringify({ error: { message: `Invalid API Key ${KEY}` } }), { status: 401 }),
    );
    const err = await client.generate(request()).catch((e: unknown) => e);
    expect(String(err)).not.toContain(KEY);
  });
});
