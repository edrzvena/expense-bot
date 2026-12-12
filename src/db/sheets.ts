import { z } from 'zod';
import { isCategory, type Category } from '../categories.js';
import type { Expense, NewExpense } from '../types.js';
import type { ExpenseRepo } from './repo.js';

export interface SheetsRepoOptions {
  /** Apps Script Web App URL (ends with /exec). */
  url: string;
  /** Must match the SECRET Script Property in Apps Script. */
  secret: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

type Action = 'insert' | 'listBetween' | 'listRecent' | 'deleteLast';

const FAIL_PREFIX: Record<Action, string> = {
  insert: 'Failed to save expenses',
  listBetween: 'Failed to read expenses',
  listRecent: 'Failed to read expenses',
  deleteLast: 'Failed to delete expense',
};

const expenseSchema = z.object({
  id: z.coerce.number().int().positive(),
  userId: z.coerce.number().int().positive(),
  description: z.string(),
  amountIdr: z.coerce.number().int(),
  category: z.string().transform((c): Category => (isCategory(c) ? c : 'lainnya')),
  spentOn: z.string(),
  createdAt: z.string(),
});

const envelopeSchema = z.union([
  z.object({ ok: z.literal(true), data: z.unknown() }),
  z.object({ ok: z.literal(false), error: z.string() }),
]);

/** An explicit rejection from the script (ok:false). Not retried: the answer will not change. */
class ScriptError extends Error {}

/**
 * Google Sheets repo via an Apps Script Web App (apps-script/Code.gs).
 * User isolation is enforced in the script; every action here always sends the userId.
 * Reads are retried once on failure; writes are not, so nothing gets recorded twice.
 */
export class SheetsExpenseRepo implements ExpenseRepo {
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly opts: SheetsRepoOptions) {
    this.fetchFn = opts.fetch ?? globalThis.fetch;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
  }

  async insert(userId: number, items: readonly NewExpense[]): Promise<Expense[]> {
    const data = await this.call('insert', userId, { items }, false);
    return this.parse('insert', z.array(expenseSchema), data);
  }

  async listBetween(
    userId: number,
    from: string,
    to: string,
    opts: { category?: Category } = {},
  ): Promise<Expense[]> {
    const data = await this.call('listBetween', userId, { from, to, category: opts.category }, true);
    return this.parse('listBetween', z.array(expenseSchema), data);
  }

  async listRecent(userId: number, limit: number): Promise<Expense[]> {
    const data = await this.call('listRecent', userId, { limit }, true);
    return this.parse('listRecent', z.array(expenseSchema), data);
  }

  async deleteLast(userId: number): Promise<Expense | null> {
    const data = await this.call('deleteLast', userId, {}, false);
    return this.parse('deleteLast', expenseSchema.nullable(), data);
  }

  private parse<T>(action: Action, schema: z.ZodType<T>, data: unknown): T {
    const result = schema.safeParse(data);
    if (!result.success) throw this.fail(action, 'unexpected data format from Apps Script');
    return result.data;
  }

  private async call(action: Action, userId: number, args: object, retry: boolean): Promise<unknown> {
    const attempts = retry ? 2 : 1;
    let lastError: unknown;
    for (let i = 0; i < attempts; i++) {
      try {
        return await this.send(action, userId, args);
      } catch (error) {
        lastError = error;
        if (error instanceof ScriptError) break;
      }
    }
    throw this.fail(action, describe(lastError, this.timeoutMs), lastError);
  }

  private async send(action: Action, userId: number, args: object): Promise<unknown> {
    // Apps Script answers a POST with a 302 redirect to googleusercontent.com; fetch follows it.
    const res = await this.fetchFn(this.opts.url, {
      method: 'POST',
      redirect: 'follow',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: this.opts.secret, action, userId, ...args }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    let body: unknown;
    try {
      body = JSON.parse(await res.text());
    } catch {
      throw new Error('Apps Script response is not JSON (check the deployment: Execute as Me, access Anyone)');
    }
    const envelope = envelopeSchema.safeParse(body);
    if (!envelope.success) throw new Error('unexpected Apps Script response format');
    if (!envelope.data.ok) throw new ScriptError(envelope.data.error);
    return envelope.data.data;
  }

  private fail(action: Action, detail: string, cause?: unknown): Error {
    const safe = detail.split(this.opts.secret).join('***');
    return new Error(`${FAIL_PREFIX[action]}: ${safe}`, cause instanceof ScriptError ? undefined : { cause });
  }
}

function describe(error: unknown, timeoutMs: number): string {
  if (error instanceof Error && error.name === 'TimeoutError') return `timed out after ${timeoutMs} ms`;
  return error instanceof Error ? error.message : String(error);
}
