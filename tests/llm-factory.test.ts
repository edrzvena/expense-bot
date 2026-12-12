import { describe, expect, it } from 'vitest';
import { createLlmClient } from '../src/llm/factory.js';
import { GeminiClient } from '../src/llm/gemini.js';
import { GroqClient } from '../src/llm/groq.js';

describe('createLlmClient', () => {
  it('creates the client for the provider', () => {
    expect(createLlmClient({ provider: 'groq', apiKey: 'k', model: 'm' })).toBeInstanceOf(GroqClient);
    expect(createLlmClient({ provider: 'gemini', apiKey: 'k', model: 'm' })).toBeInstanceOf(GeminiClient);
  });
});
