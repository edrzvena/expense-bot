import { ApiError, GoogleGenAI, Type, type Content, type Schema } from '@google/genai';
import { LlmError, classifyStatus, withRetry } from './errors.js';
import type {
  ChatMessage,
  FunctionCallPart,
  GenerateRequest,
  JsonSchema,
  LlmClient,
  LlmResponse,
} from './types.js';

const TYPE_MAP = {
  object: Type.OBJECT,
  string: Type.STRING,
  number: Type.NUMBER,
  integer: Type.INTEGER,
  boolean: Type.BOOLEAN,
  array: Type.ARRAY,
} as const;

function toSchema(schema: JsonSchema): Schema {
  const out: Schema = { type: TYPE_MAP[schema.type] };
  if (schema.description) out.description = schema.description;
  if (schema.enum) out.enum = [...schema.enum];
  if (schema.required) out.required = [...schema.required];
  if (schema.minimum !== undefined) out.minimum = schema.minimum;
  if (schema.maximum !== undefined) out.maximum = schema.maximum;
  if (schema.items) out.items = toSchema(schema.items);
  if (schema.properties) {
    out.properties = Object.fromEntries(
      Object.entries(schema.properties).map(([key, value]) => [key, toSchema(value)]),
    );
  }
  return out;
}

/**
 * Output token cap per call (thinking tokens included). Limits cost when the model is coaxed
 * into writing at length (jailbreak); normal replies are a sentence or two, or a function call.
 */
export const GEMINI_MAX_OUTPUT_TOKENS = 1024;

export interface GeminiClientOptions {
  apiKey: string;
  model: string;
  maxOutputTokens?: number;
  retryAttempts?: number;
  retryBaseDelayMs?: number;
}

export class GeminiClient implements LlmClient {
  private readonly ai: GoogleGenAI;
  private readonly model: string;
  private readonly retryAttempts: number;
  private readonly retryBaseDelayMs: number;
  private readonly maxOutputTokens: number;

  constructor(opts: GeminiClientOptions) {
    this.ai = new GoogleGenAI({ apiKey: opts.apiKey });
    this.model = opts.model;
    this.retryAttempts = opts.retryAttempts ?? 3;
    this.retryBaseDelayMs = opts.retryBaseDelayMs ?? 1000;
    this.maxOutputTokens = opts.maxOutputTokens ?? GEMINI_MAX_OUTPUT_TOKENS;
  }

  async generate(request: GenerateRequest): Promise<LlmResponse> {
    const response = await withRetry(() => this.callApi(request), {
      attempts: this.retryAttempts,
      baseDelayMs: this.retryBaseDelayMs,
    });

    const content = response.candidates?.[0]?.content;
    const parts = content?.parts ?? [];

    // Extract text manually: response.text prints a warning when a functionCall part is present.
    const text =
      parts
        .filter((p) => typeof p.text === 'string' && !p.thought)
        .map((p) => p.text)
        .join('')
        .trim() || undefined;

    const functionCalls: FunctionCallPart[] = (response.functionCalls ?? []).map((call) => ({
      name: call.name ?? '',
      args: call.args ?? {},
      ...(call.id ? { id: call.id } : {}),
    }));

    const message: ChatMessage = { role: 'model', parts: parts as ChatMessage['parts'] };
    const usage = response.usageMetadata;

    return {
      message,
      text,
      functionCalls,
      usage: {
        inputTokens: usage?.promptTokenCount ?? 0,
        outputTokens: (usage?.candidatesTokenCount ?? 0) + (usage?.thoughtsTokenCount ?? 0),
      },
    };
  }

  private async callApi(request: GenerateRequest) {
    try {
      return await this.ai.models.generateContent({
        model: this.model,
        // ChatMessage is compatible with Content; cast because parts may carry extra fields.
        contents: request.messages as unknown as Content[],
        config: {
          systemInstruction: request.system,
          maxOutputTokens: this.maxOutputTokens,
          tools: [
            {
              functionDeclarations: request.tools.map((tool) => ({
                name: tool.name,
                description: tool.description,
                parameters: toSchema(tool.parameters),
              })),
            },
          ],
        },
      });
    } catch (error) {
      if (error instanceof ApiError) {
        throw new LlmError(`Gemini API error ${error.status}: ${error.message}`, classifyStatus(error.status), {
          cause: error,
        });
      }
      // Network failures are treated as transient.
      throw new LlmError(`Could not reach Gemini: ${String(error)}`, 'unavailable', { cause: error });
    }
  }
}
