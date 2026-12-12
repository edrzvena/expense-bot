import { describe, expect, it } from 'vitest';
import { InMemoryExpenseRepo } from '../src/db/memory.js';
import { LlmError } from '../src/llm/errors.js';
import { PendingStore } from '../src/pending.js';
import { ExpenseService, MAX_INPUT_CHARS } from '../src/service.js';
import { NOW, ScriptedLlm, callResponse, textResponse } from './helpers.js';

function setup(script: ConstructorParameters<typeof ScriptedLlm>[0] = [], pending = new PendingStore()) {
  const repo = new InMemoryExpenseRepo();
  const llm = new ScriptedLlm(script);
  const service = new ExpenseService({ llm, repo, pending, confirmAboveIdr: 1_000_000, now: () => NOW });
  return { repo, llm, service, pending };
}

const record = (...items: Array<{ description: string; amount_text: string; category: string }>) =>
  callResponse('record_expenses', { items });

describe('ExpenseService.handleText', () => {
  it('replies with a code-formatted recording summary (not model text)', async () => {
    const { service } = setup([record({ description: 'kopi', amount_text: '18rb', category: 'makan_minum' })]);
    const reply = await service.handleText(1, 'kopi 18rb');
    expect(reply.text).toContain('✅ Tercatat:');
    expect(reply.text).toContain('Rp 18.000');
    expect(reply.confirmId).toBeUndefined();
  });

  it("passes the model's text answer through for questions", async () => {
    const { service } = setup([callResponse('list_recent_expenses', {}), textResponse('Belum ada catatan.')]);
    expect((await service.handleText(1, 'tadi catat apa?')).text).toBe('Belum ada catatan.');
  });

  it('large amounts await confirmation and are not saved yet', async () => {
    const { service, repo } = setup([record({ description: 'laptop', amount_text: '12jt', category: 'belanja' })]);
    const reply = await service.handleText(1, 'laptop 12jt');

    expect(reply.confirmId).toBeTruthy();
    expect(reply.text).toContain('⚠️ Cek dulu');
    expect(await repo.listRecent(1, 10)).toHaveLength(0);
  });

  it('shows rejected items with their reasons', async () => {
    const { service } = setup([record({ description: 'bensin', amount_text: 'goceng', category: 'transportasi' })]);
    const reply = await service.handleText(1, 'bensin goceng');
    expect(reply.text).toContain('❌ Nggak bisa dicatat');
    expect(reply.text).toContain('nggak kebaca');
  });

  it('rejects empty and overly long messages without calling the LLM', async () => {
    const { service, llm } = setup();
    expect((await service.handleText(1, '   ')).text).toContain('kosong');
    expect((await service.handleText(1, 'x'.repeat(MAX_INPUT_CHARS + 1))).text).toContain('kepanjangan');
    expect(llm.requests).toHaveLength(0);
  });

  it.each([
    ['rate_limit', 'Kuota AI'],
    ['unavailable', 'nggak bisa dihubungi'],
    ['invalid_request', 'nggak bisa memproses'],
  ] as const)('LLM error %s is explained to the user in friendly terms', async (kind, expected) => {
    const { service } = setup([new LlmError('gagal', kind)]);
    expect((await service.handleText(1, 'kopi 18rb')).text).toContain(expected);
  });

  it('unexpected errors do not leak technical details', async () => {
    const { service } = setup([new Error('connection string postgres://secret')]);
    const reply = await service.handleText(1, 'kopi 18rb');
    expect(reply.text).toBe('Ada masalah di sistem. Coba lagi nanti ya.');
  });
});

describe('confirmation', () => {
  const bigPurchase = () => record({ description: 'laptop', amount_text: '12jt', category: 'belanja' });

  it('confirm saves the pending entry', async () => {
    const { service, repo } = setup([bigPurchase()]);
    const { confirmId } = await service.handleText(1, 'laptop 12jt');

    const text = await service.confirm(1, confirmId ?? '');

    expect(text).toContain('Rp 12.000.000');
    expect(await repo.listRecent(1, 10)).toHaveLength(1);
  });

  it('confirm only works once', async () => {
    const { service, repo } = setup([bigPurchase()]);
    const { confirmId = '' } = await service.handleText(1, 'laptop 12jt');

    await service.confirm(1, confirmId);
    const second = await service.confirm(1, confirmId);

    expect(second).toContain('kedaluwarsa');
    expect(await repo.listRecent(1, 10)).toHaveLength(1);
  });

  it("other users cannot confirm or cancel someone else's entry", async () => {
    const { service, repo } = setup([bigPurchase()]);
    const { confirmId = '' } = await service.handleText(1, 'laptop 12jt');

    expect(await service.confirm(2, confirmId)).toContain('kedaluwarsa');
    expect(service.cancel(2, confirmId)).toContain('kedaluwarsa');
    expect(await repo.listRecent(2, 10)).toHaveLength(0);

    // The real owner can still confirm.
    expect(await service.confirm(1, confirmId)).toContain('Tercatat');
  });

  it('cancel discards the entry without saving', async () => {
    const { service, repo } = setup([bigPurchase()]);
    const { confirmId = '' } = await service.handleText(1, 'laptop 12jt');

    expect(service.cancel(1, confirmId)).toBe('❌ Dibatalkan.');
    expect(await repo.listRecent(1, 10)).toHaveLength(0);
  });

  it('confirmation expires after the TTL', async () => {
    let clock = 0;
    const pending = new PendingStore(1000, () => clock);
    const { service, repo } = setup([bigPurchase()], pending);
    const { confirmId = '' } = await service.handleText(1, 'laptop 12jt');

    clock = 1001;
    expect(await service.confirm(1, confirmId)).toContain('kedaluwarsa');
    expect(await repo.listRecent(1, 10)).toHaveLength(0);
  });
});

describe('recap and deleteLast', () => {
  it('recap totals today, this week, and this month', async () => {
    const { service, repo } = setup();
    await repo.insert(1, [
      { description: 'a', amountIdr: 10_000, category: 'makan_minum', spentOn: '2026-12-12' }, // today
      { description: 'b', amountIdr: 20_000, category: 'transportasi', spentOn: '2026-12-08' }, // this week
      { description: 'c', amountIdr: 30_000, category: 'belanja', spentOn: '2026-12-02' }, // this month
      { description: 'd', amountIdr: 99_000, category: 'belanja', spentOn: '2026-11-30' }, // last month
    ]);
    await repo.insert(2, [
      { description: 'orang lain', amountIdr: 500_000, category: 'belanja', spentOn: '2026-12-12' },
    ]);

    const text = await service.recap(1);

    expect(text).toContain('Hari ini: Rp 10.000 (1x)');
    expect(text).toContain('Minggu ini: Rp 30.000 (2x)');
    expect(text).toContain('Bulan ini: Rp 60.000 (3x)');
    expect(text).not.toContain('99.000');
    expect(text).not.toContain('500.000');
  });

  it('recap for a new user does not error', async () => {
    const { service } = setup();
    expect(await service.recap(1)).toContain('Rp 0');
  });

  it('deleteLast removes the latest entry, then says when none are left', async () => {
    const { service, repo } = setup();
    await repo.insert(1, [
      { description: 'kopi', amountIdr: 18_000, category: 'makan_minum', spentOn: '2026-12-12' },
    ]);

    expect(await service.deleteLast(1)).toContain('kopi');
    expect(await service.deleteLast(1)).toContain('Belum ada');
  });
});
