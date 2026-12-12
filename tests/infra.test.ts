import { describe, expect, it, vi } from 'vitest';
import { ConfigError, loadConfig } from '../src/config.js';
import { LlmError, classifyStatus, withRetry } from '../src/llm/errors.js';
import { PendingStore } from '../src/pending.js';
import { RateLimiter } from '../src/ratelimit.js';

describe('RateLimiter', () => {
  it('limits per user within a window and recovers afterwards', () => {
    let clock = 0;
    const limiter = new RateLimiter(2, 1000, () => clock);

    expect(limiter.allow(1)).toBe(true);
    expect(limiter.allow(1)).toBe(true);
    expect(limiter.allow(1)).toBe(false);
    expect(limiter.allow(2)).toBe(true); // other users are unaffected

    clock = 1001;
    expect(limiter.allow(1)).toBe(true);
  });
});

describe('PendingStore', () => {
  it('an entry can only be taken once, by its owner', () => {
    const store = new PendingStore();
    const id = store.create(1, [{ description: 'x', amountIdr: 1000, category: 'lainnya', spentOn: '2026-12-12' }]);

    expect(store.take(2, id)).toBeNull();
    expect(store.take(1, id)).toHaveLength(1);
    expect(store.take(1, id)).toBeNull();
  });
});

describe('withRetry', () => {
  const noSleep = (_ms: number) => Promise.resolve();

  it('retries transient errors and then succeeds', async () => {
    const fn = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new LlmError('429', 'rate_limit'))
      .mockRejectedValueOnce(new LlmError('503', 'unavailable'))
      .mockResolvedValue('ok');

    await expect(withRetry(fn, { attempts: 3, baseDelayMs: 1, sleep: noSleep })).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('delay doubles on each attempt', async () => {
    const sleep = vi.fn(noSleep);
    const fn = vi.fn<() => Promise<string>>().mockRejectedValue(new LlmError('429', 'rate_limit'));

    await expect(withRetry(fn, { attempts: 3, baseDelayMs: 100, sleep })).rejects.toBeInstanceOf(LlmError);
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([100, 200]);
  });

  it('does not retry permanent errors', async () => {
    const fn = vi.fn<() => Promise<string>>().mockRejectedValue(new LlmError('400', 'invalid_request'));
    await expect(withRetry(fn, { attempts: 3, baseDelayMs: 1, sleep: noSleep })).rejects.toBeInstanceOf(LlmError);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('classifyStatus', () => {
    expect(classifyStatus(429)).toBe('rate_limit');
    expect(classifyStatus(503)).toBe('unavailable');
    expect(classifyStatus(400)).toBe('invalid_request');
    expect(classifyStatus(undefined)).toBe('unknown');
  });
});

describe('loadConfig', () => {
  const valid = {
    TELEGRAM_BOT_TOKEN: 'token',
    GROQ_API_KEY: 'gsk_key',
    SHEETS_WEBAPP_URL: 'https://script.google.com/macros/s/abc/exec',
    SHEETS_SECRET: 'rahasia-panjang-123456',
  };

  it('uses defaults for optional values', () => {
    const config = loadConfig(valid);
    expect(config.llm).toEqual({ provider: 'groq', apiKey: 'gsk_key', model: 'openai/gpt-oss-120b' });
    expect(config.confirmAboveIdr).toBe(1_000_000);
    expect(config.rateLimitPerMinute).toBe(10);
    expect(config.allowedUserIds.size).toBe(0);
  });

  it('treats empty .env values ("KEY=") as unset', () => {
    const config = loadConfig({ ...valid, GROQ_MODEL: '', LLM_PROVIDER: '', CONFIRM_ABOVE_IDR: '', ALLOWED_USER_IDS: '' });
    expect(config.llm.model).toBe('openai/gpt-oss-120b');
    expect(config.confirmAboveIdr).toBe(1_000_000);
  });

  it('reads the allowed user list', () => {
    const config = loadConfig({ ...valid, ALLOWED_USER_IDS: '123, 456' });
    expect([...config.allowedUserIds]).toEqual([123, 456]);
  });

  it('reports every problem at once', () => {
    try {
      loadConfig({ SHEETS_WEBAPP_URL: 'bukan-url' });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      const message = (error as ConfigError).message;
      expect(message).toContain('TELEGRAM_BOT_TOKEN');
      expect(message).toContain('GROQ_API_KEY');
      expect(message).toContain('SHEETS_WEBAPP_URL');
      expect(message).toContain('SHEETS_SECRET');
    }
  });

  it('can select Gemini; the Groq key is not required', () => {
    const config = loadConfig({ ...valid, GROQ_API_KEY: undefined, LLM_PROVIDER: 'gemini', GEMINI_API_KEY: 'gem' });
    expect(config.llm).toEqual({ provider: 'gemini', apiKey: 'gem', model: 'gemini-3.8-flash' });
  });

  it('rejects Gemini without GEMINI_API_KEY', () => {
    expect(() => loadConfig({ ...valid, LLM_PROVIDER: 'gemini' })).toThrow(/GEMINI_API_KEY/);
  });

  it('GROQ_MODEL can be overridden', () => {
    expect(loadConfig({ ...valid, GROQ_MODEL: 'openai/gpt-oss-20b' }).llm.model).toBe('openai/gpt-oss-20b');
  });

  it('rejects an unknown LLM_PROVIDER', () => {
    expect(() => loadConfig({ ...valid, LLM_PROVIDER: 'chatgpt' })).toThrow(/LLM_PROVIDER/);
  });

  it('reads the Sheets configuration', () => {
    const config = loadConfig(valid);
    expect(config.sheetsWebappUrl).toBe('https://script.google.com/macros/s/abc/exec');
    expect(config.sheetsSecret).toBe('rahasia-panjang-123456');
  });

  it('rejects a short SHEETS_SECRET', () => {
    expect(() => loadConfig({ ...valid, SHEETS_SECRET: 'pendek' })).toThrow(/SHEETS_SECRET/);
  });

  it('rejects a non-https SHEETS_WEBAPP_URL', () => {
    expect(() => loadConfig({ ...valid, SHEETS_WEBAPP_URL: 'http://script.google.com/x' })).toThrow(ConfigError);
  });

  it('rejects invalid user IDs', () => {
    expect(() => loadConfig({ ...valid, ALLOWED_USER_IDS: '123,abc' })).toThrow(ConfigError);
  });
});
