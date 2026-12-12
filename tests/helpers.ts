import type {
  FunctionCallPart,
  GenerateRequest,
  LlmClient,
  LlmResponse,
} from '../src/llm/types.js';

/** 12 Dec 2026 10:00 WIB (Saturday). The week starts 7 Dec, the month 1 Dec. */
export const NOW = new Date('2026-12-12T03:00:00Z');
export const TODAY = '2026-12-12';

export function textResponse(text: string): LlmResponse {
  return {
    message: { role: 'model', parts: [{ text }] },
    text,
    functionCalls: [],
    usage: { inputTokens: 10, outputTokens: 5 },
  };
}

export function callResponse(name: string, args: Record<string, unknown>, id = 'call-1'): LlmResponse {
  const call: FunctionCallPart = { name, args, id };
  return {
    message: { role: 'model', parts: [{ functionCall: { name, args, id } }] },
    text: undefined,
    functionCalls: [call],
    usage: { inputTokens: 20, outputTokens: 8 },
  };
}

/** Fake LLM: returns scripted responses in order and records every request. */
export class ScriptedLlm implements LlmClient {
  readonly requests: GenerateRequest[] = [];

  constructor(private readonly script: Array<LlmResponse | Error>) {}

  async generate(request: GenerateRequest): Promise<LlmResponse> {
    // Snapshot, because the agent keeps appending to the same array.
    this.requests.push(structuredClone(request));
    const next = this.script.shift();
    if (!next) throw new Error('ScriptedLlm script exhausted');
    if (next instanceof Error) throw next;
    return next;
  }
}
