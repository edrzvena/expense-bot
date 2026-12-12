import { beforeEach, describe, expect, it } from 'vitest';
import { InMemoryExpenseRepo } from '../src/db/memory.js';
import { ToolInputError, createTools, evaluateItem, type Tool, type ToolContext } from '../src/tools.js';
import { NOW, TODAY } from './helpers.js';

const base = { userText: 'kopi 18rb', today: TODAY, confirmAboveIdr: 1_000_000 };
const raw = (over: Record<string, unknown> = {}) => ({
  description: 'kopi',
  amount_text: '18rb',
  category: 'makan_minum',
  ...over,
});

describe('evaluateItem', () => {
  it('ready to save right away when everything is reasonable', () => {
    expect(evaluateItem(raw(), base)).toEqual({
      kind: 'ready',
      item: { description: 'kopi', amountIdr: 18_000, category: 'makan_minum', spentOn: TODAY },
    });
  });

  it('rejects an unreadable amount', () => {
    const result = evaluateItem(raw({ amount_text: 'goceng' }), { ...base, userText: 'kopi goceng' });
    expect(result.kind).toBe('rejected');
  });

  it('rejects invalid and future dates', () => {
    expect(evaluateItem(raw({ spent_on: '2026-02-30' }), base).kind).toBe('rejected');
    expect(evaluateItem(raw({ spent_on: '2026-12-13' }), base).kind).toBe('rejected');
  });

  it('asks for confirmation on large amounts', () => {
    const result = evaluateItem(raw({ description: 'laptop', amount_text: '12jt' }), {
      ...base,
      userText: 'laptop 12jt',
    });
    expect(result.kind).toBe('confirm');
    if (result.kind === 'confirm') expect(result.reasons.join()).toContain('nominal besar');
  });

  it('an amount exactly at the threshold also needs confirmation', () => {
    const result = evaluateItem(raw({ amount_text: '1jt' }), { ...base, userText: 'servis 1jt' });
    expect(result.kind).toBe('confirm');
  });

  it("asks for confirmation when the model's amount is not in the user's message", () => {
    const result = evaluateItem(raw({ amount_text: '20rb' }), { ...base, userText: 'kopi dua puluh ribu' });
    expect(result.kind).toBe('confirm');
    if (result.kind === 'confirm') expect(result.reasons.join()).toContain('nggak ketemu');
  });

  it('asks for confirmation for dates more than a month ago', () => {
    const result = evaluateItem(raw({ spent_on: '2026-10-01' }), base);
    expect(result.kind).toBe('confirm');
  });

  it("accepts yesterday's date without confirmation", () => {
    const result = evaluateItem(raw({ spent_on: '2026-12-11' }), base);
    expect(result.kind).toBe('ready');
  });

  it('an unknown category falls back to "lainnya"', () => {
    const result = evaluateItem(raw({ category: 'ngawur' }), base);
    expect(result.kind === 'ready' && result.item.category).toBe('lainnya');
  });

  it('empty spent_on means today and the description is tidied', () => {
    const result = evaluateItem(raw({ spent_on: '', description: '  kopi \n susu  ' }), base);
    expect(result.kind === 'ready' && result.item).toMatchObject({ spentOn: TODAY, description: 'kopi susu' });
  });
});

function setup(userText: string, userId = 1) {
  const repo = new InMemoryExpenseRepo();
  const ctx: ToolContext = {
    userId,
    userText,
    now: NOW,
    repo,
    confirmAboveIdr: 1_000_000,
    effects: { saved: [], needsConfirmation: [], rejected: [] },
  };
  const tools = new Map(createTools().map((t) => [t.declaration.name, t]));
  const tool = (name: string): Tool => {
    const t = tools.get(name);
    if (!t) throw new Error(`tool ${name} not found`);
    return t;
  };
  return { repo, ctx, tool };
}

describe('record_expenses', () => {
  it('mixed batch: normal items saved, large ones await confirmation, broken ones rejected', async () => {
    const { repo, ctx, tool } = setup('kopi 18rb, laptop 12jt, bensin goceng');
    await tool('record_expenses').run(
      {
        items: [
          raw(),
          raw({ description: 'laptop', amount_text: '12jt', category: 'belanja' }),
          raw({ description: 'bensin', amount_text: 'goceng', category: 'transportasi' }),
        ],
      },
      ctx,
    );

    expect(ctx.effects.saved).toHaveLength(1);
    expect(ctx.effects.needsConfirmation).toHaveLength(1);
    expect(ctx.effects.rejected).toHaveLength(1);
    // Items awaiting confirmation must not be stored yet.
    expect(await repo.listRecent(1, 10)).toHaveLength(1);
  });

  it('throws ToolInputError for malformed arguments', async () => {
    const { ctx, tool } = setup('x');
    await expect(tool('record_expenses').run({ items: [] }, ctx)).rejects.toBeInstanceOf(ToolInputError);
    await expect(tool('record_expenses').run({}, ctx)).rejects.toBeInstanceOf(ToolInputError);
  });

  it('marks itself as ending the turn', () => {
    expect(setup('x').tool('record_expenses').endsTurn).toBe(true);
  });
});

describe('get_spending_summary', () => {
  let s: ReturnType<typeof setup>;
  beforeEach(async () => {
    s = setup('berapa?');
    await s.repo.insert(1, [
      { description: 'kopi', amountIdr: 18_000, category: 'makan_minum', spentOn: '2026-12-10' },
      { description: 'gojek', amountIdr: 23_000, category: 'transportasi', spentOn: '2026-12-02' },
      { description: 'bulan lalu', amountIdr: 100_000, category: 'belanja', spentOn: '2026-11-20' },
    ]);
    await s.repo.insert(2, [
      { description: 'milik user lain', amountIdr: 999_000, category: 'belanja', spentOn: '2026-12-10' },
    ]);
  });

  it('totals this month for that user only', async () => {
    const result = await s.tool('get_spending_summary').run({ period: 'this_month' }, s.ctx);
    expect(result).toMatchObject({
      from: '2026-12-01',
      to: '2026-12-12',
      total_idr: 41_000,
      transaction_count: 2,
      truncated: false,
    });
  });

  it('can filter by category', async () => {
    const result = await s.tool('get_spending_summary').run(
      { period: 'this_month', category: 'makan_minum' },
      s.ctx,
    );
    expect(result).toMatchObject({ total_idr: 18_000, transaction_count: 1 });
  });

  it('supports custom ranges', async () => {
    const result = await s.tool('get_spending_summary').run(
      { period: 'custom', from: '2026-11-01', to: '2026-12-31' },
      s.ctx,
    );
    expect(result).toMatchObject({ total_idr: 141_000 });
  });

  it.each([
    [{ period: 'custom' }],
    [{ period: 'custom', from: '2026-12-10', to: '2026-12-01' }],
    [{ period: 'custom', from: '2020-01-01', to: '2026-12-31' }],
    [{ period: 'minggu_depan' }],
    [{ period: 'this_month', category: 'ngawur' }],
  ])('rejects invalid arguments %j', async (args) => {
    await expect(s.tool('get_spending_summary').run(args, s.ctx)).rejects.toBeInstanceOf(ToolInputError);
  });
});

describe('list_recent_expenses', () => {
  it("limits the count and returns only that user's data", async () => {
    const { repo, ctx, tool } = setup('apa aja?');
    await repo.insert(1, [
      { description: 'a', amountIdr: 1_000, category: 'lainnya', spentOn: TODAY },
      { description: 'b', amountIdr: 2_000, category: 'lainnya', spentOn: TODAY },
    ]);
    await repo.insert(2, [{ description: 'lain', amountIdr: 3_000, category: 'lainnya', spentOn: TODAY }]);

    const result = await tool('list_recent_expenses').run({ limit: 1 }, ctx);
    expect(result).toEqual({
      items: [{ description: 'b', amount_idr: 2_000, category: 'lainnya', spent_on: TODAY }],
    });
  });

  it('rejects an out-of-range limit', async () => {
    const { ctx, tool } = setup('x');
    await expect(tool('list_recent_expenses').run({ limit: 500 }, ctx)).rejects.toBeInstanceOf(ToolInputError);
  });
});
