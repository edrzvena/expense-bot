import { beforeEach, describe, expect, it } from 'vitest';
import { InMemoryExpenseRepo } from '../src/db/memory.js';
import type { NewExpense } from '../src/types.js';

const item = (over: Partial<NewExpense> = {}): NewExpense => ({
  description: 'kopi',
  amountIdr: 18_000,
  category: 'makan_minum',
  spentOn: '2026-12-12',
  ...over,
});

describe('InMemoryExpenseRepo (ExpenseRepo contract)', () => {
  let repo: InMemoryExpenseRepo;
  beforeEach(() => {
    repo = new InMemoryExpenseRepo();
  });

  it("each user's data is isolated", async () => {
    await repo.insert(1, [item({ description: 'punya user 1' })]);
    await repo.insert(2, [item({ description: 'punya user 2', amountIdr: 99_000 })]);

    const user1 = await repo.listBetween(1, '2026-12-01', '2026-12-31');
    expect(user1.map((e) => e.description)).toEqual(['punya user 1']);
    expect((await repo.listRecent(2, 10)).map((e) => e.description)).toEqual(['punya user 2']);
  });

  it("deleteLast only removes that user's entry and soft-deletes it", async () => {
    await repo.insert(1, [item({ description: 'a' }), item({ description: 'b' })]);
    await repo.insert(2, [item({ description: 'milik user 2' })]);

    const deleted = await repo.deleteLast(1);
    expect(deleted?.description).toBe('b');
    expect((await repo.listRecent(1, 10)).map((e) => e.description)).toEqual(['a']);
    expect(await repo.listRecent(2, 10)).toHaveLength(1);
  });

  it('repeated deleteLast works backwards, then returns null when empty', async () => {
    await repo.insert(1, [item({ description: 'a' })]);
    expect((await repo.deleteLast(1))?.description).toBe('a');
    expect(await repo.deleteLast(1)).toBeNull();
  });

  it('listBetween filters by date and category', async () => {
    await repo.insert(1, [
      item({ spentOn: '2026-11-30' }),
      item({ spentOn: '2026-12-05' }),
      item({ spentOn: '2026-12-06', category: 'transportasi' }),
    ]);
    expect(await repo.listBetween(1, '2026-12-01', '2026-12-31')).toHaveLength(2);
    const onlyTransport = await repo.listBetween(1, '2026-12-01', '2026-12-31', { category: 'transportasi' });
    expect(onlyTransport).toHaveLength(1);
  });

  it('listBetween sorts newest date first', async () => {
    await repo.insert(1, [item({ spentOn: '2026-12-01' }), item({ spentOn: '2026-12-09' })]);
    const rows = await repo.listBetween(1, '2026-12-01', '2026-12-31');
    expect(rows.map((r) => r.spentOn)).toEqual(['2026-12-09', '2026-12-01']);
  });
});
