import { GeminiClient } from './gemini.js';
import { GroqClient } from './groq.js';
import type { LlmClient } from './types.js';

export type LlmProvider = 'groq' | 'gemini';

export interface LlmConfig {
  provider: LlmProvider;
  apiKey: string;
  model: string;
}

export function createLlmClient(config: LlmConfig): LlmClient {
  switch (config.provider) {
    case 'groq':
      return new GroqClient({ apiKey: config.apiKey, model: config.model });
    case 'gemini':
      return new GeminiClient({ apiKey: config.apiKey, model: config.model });
  }
}
