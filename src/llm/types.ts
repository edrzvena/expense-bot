/** Tool parameter schema, kept provider-neutral so it is not tied to one LLM vendor. */
export interface JsonSchema {
  type: 'object' | 'string' | 'number' | 'integer' | 'boolean' | 'array';
  description?: string;
  enum?: readonly string[];
  properties?: Record<string, JsonSchema>;
  required?: readonly string[];
  items?: JsonSchema;
  minimum?: number;
  maximum?: number;
}

export interface ToolDeclaration {
  name: string;
  description: string;
  parameters: JsonSchema;
}

export interface FunctionCallPart {
  name: string;
  args: Record<string, unknown>;
  id?: string;
}

/**
 * A message part. Extra fields (e.g. Gemini's thoughtSignature) are passed through untouched,
 * because the provider requires the model's message to be sent back intact on the next turn.
 */
export interface ChatPart {
  text?: string;
  functionCall?: { name?: string; args?: Record<string, unknown>; id?: string };
  functionResponse?: { name: string; response: Record<string, unknown>; id?: string };
  [key: string]: unknown;
}

export interface ChatMessage {
  role: 'user' | 'model';
  parts: ChatPart[];
}

export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface LlmResponse {
  /** The model's message as-is, to be appended to the conversation history. */
  message: ChatMessage;
  text: string | undefined;
  functionCalls: FunctionCallPart[];
  usage: LlmUsage;
}

export interface GenerateRequest {
  system: string;
  messages: ChatMessage[];
  tools: ToolDeclaration[];
}

export interface LlmClient {
  generate(request: GenerateRequest): Promise<LlmResponse>;
}
