import { z } from 'zod';
import type { LlmConfig } from './llm/factory.js';
import { GROQ_DEFAULT_MODEL } from './llm/groq.js';

export interface Config {
  telegramToken: string;
  llm: LlmConfig;
  /** Apps Script Web App URL (ends with /exec). */
  sheetsWebappUrl: string;
  /** Must match the SECRET Script Property in Apps Script. */
  sheetsSecret: string;
  /** Empty = everyone may use the bot. */
  allowedUserIds: Set<number>;
  confirmAboveIdr: number;
  rateLimitPerMinute: number;
}

export class ConfigError extends Error {
  constructor(readonly issues: string[]) {
    super(`Invalid configuration:\n${issues.map((i) => `  - ${i}`).join('\n')}`);
    this.name = 'ConfigError';
  }
}

/** Empty values in .env ("KEY=") are treated as unset. */
const blankAsUndefined = (value: unknown) => (value === '' ? undefined : value);

const required = () => z.string({ error: 'is required' }).min(1, 'is required');

const envSchema = z.object({
  TELEGRAM_BOT_TOKEN: required(),
  LLM_PROVIDER: z.preprocess(
    blankAsUndefined,
    z.enum(['groq', 'gemini'], { error: 'must be groq or gemini' }).default('groq'),
  ),
  GROQ_API_KEY: z.preprocess(blankAsUndefined, z.string().optional()),
  GROQ_MODEL: z.preprocess(blankAsUndefined, z.string().default(GROQ_DEFAULT_MODEL)),
  GEMINI_API_KEY: z.preprocess(blankAsUndefined, z.string().optional()),
  GEMINI_MODEL: z.preprocess(blankAsUndefined, z.string().default('gemini-3.8-flash')),
  SHEETS_WEBAPP_URL: z
    .string({ error: 'is required' })
    .url('must be a URL')
    .startsWith('https://', 'must start with https://'),
  SHEETS_SECRET: required().min(16, 'must be at least 16 characters'),
  ALLOWED_USER_IDS: z.preprocess(blankAsUndefined, z.string().default('')),
  CONFIRM_ABOVE_IDR: z.preprocess(blankAsUndefined, z.coerce.number().int().positive().default(1_000_000)),
  RATE_LIMIT_PER_MINUTE: z.preprocess(blankAsUndefined, z.coerce.number().int().positive().default(10)),
});

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const parsed = envSchema.safeParse(env);
  const issues = parsed.success ? [] : parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);

  // Only the selected provider's key is required. Checked separately so it is reported alongside other errors.
  const provider = blankAsUndefined(env.LLM_PROVIDER) ?? 'groq';
  const keyName = provider === 'gemini' ? 'GEMINI_API_KEY' : 'GROQ_API_KEY';
  if ((provider === 'groq' || provider === 'gemini') && !blankAsUndefined(env[keyName])) {
    issues.push(`${keyName}: is required when LLM_PROVIDER=${provider}`);
  }
  if (!parsed.success || issues.length > 0) throw new ConfigError(issues);
  const e = parsed.data;
  const llm: LlmConfig =
    e.LLM_PROVIDER === 'gemini'
      ? { provider: 'gemini', apiKey: e.GEMINI_API_KEY!, model: e.GEMINI_MODEL }
      : { provider: 'groq', apiKey: e.GROQ_API_KEY!, model: e.GROQ_MODEL };

  const allowedUserIds = new Set<number>();
  const badIds: string[] = [];
  for (const raw of e.ALLOWED_USER_IDS.split(',').map((s) => s.trim()).filter(Boolean)) {
    const id = Number(raw);
    if (Number.isSafeInteger(id) && id > 0) allowedUserIds.add(id);
    else badIds.push(raw);
  }
  if (badIds.length > 0) {
    throw new ConfigError([`ALLOWED_USER_IDS: invalid ID(s): ${badIds.join(', ')}`]);
  }

  return {
    telegramToken: e.TELEGRAM_BOT_TOKEN,
    llm,
    sheetsWebappUrl: e.SHEETS_WEBAPP_URL,
    sheetsSecret: e.SHEETS_SECRET,
    allowedUserIds,
    confirmAboveIdr: e.CONFIRM_ABOVE_IDR,
    rateLimitPerMinute: e.RATE_LIMIT_PER_MINUTE,
  };
}
