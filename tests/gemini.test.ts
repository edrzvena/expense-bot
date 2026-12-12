import { describe, expect, it, vi } from 'vitest';
import { GEMINI_MAX_OUTPUT_TOKENS, GeminiClient } from '../src/llm/gemini.js';

function stubbed(opts: { maxOutputTokens?: number } = {}) {
  const client = new GeminiClient({ apiKey: 'key', model: 'model', retryAttempts: 1, ...opts });
  const generateContent = vi.fn().mockResolvedValue({
    candidates: [{ content: { role: 'model', parts: [{ text: 'halo' }] } }],
    functionCalls: [],
    usageMetadata: {},
  });
  (client as unknown as { ai: { models: { generateContent: typeof generateContent } } }).ai.models.generateContent =
    generateContent;
  return { client, generateContent };
}

const request = { system: 's', messages: [{ role: 'user' as const, parts: [{ text: 'hai' }] }], tools: [] };

describe('GeminiClient', () => {
  it('caps model output length by default', async () => {
    const { client, generateContent } = stubbed();
    await client.generate(request);
    expect(GEMINI_MAX_OUTPUT_TOKENS).toBe(1024);
    expect(generateContent.mock.calls[0]![0].config.maxOutputTokens).toBe(1024);
  });

  it('output length cap is configurable', async () => {
    const { client, generateContent } = stubbed({ maxOutputTokens: 2048 });
    await client.generate(request);
    expect(generateContent.mock.calls[0]![0].config.maxOutputTokens).toBe(2048);
  });
});
