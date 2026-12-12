import { describe, expect, it } from 'vitest';
import { runAgent } from '../src/agent.js';
import { InMemoryExpenseRepo } from '../src/db/memory.js';
import type { ExpenseRepo } from '../src/db/repo.js';
import { NOW, ScriptedLlm, callResponse, textResponse } from './helpers.js';

function setup(script: ConstructorParameters<typeof ScriptedLlm>[0], repo: ExpenseRepo = new InMemoryExpenseRepo()) {
  const llm = new ScriptedLlm(script);
  const run = (text: string, userId = 1) =>
    runAgent({ llm, repo, confirmAboveIdr: 1_000_000, now: () => NOW }, { userId, text });
  return { llm, repo, run };
}

describe('runAgent', () => {
  it('records expenses with a single LLM call', async () => {
    const { llm, repo, run } = setup([
      callResponse('record_expenses', {
        items: [{ description: 'kopi', amount_text: '18rb', category: 'makan_minum' }],
      }),
    ]);

    const result = await run('kopi 18rb');

    expect(result.reply).toBeNull();
    expect(result.effects.saved).toHaveLength(1);
    expect(llm.requests).toHaveLength(1);
    expect(result.llmCalls).toBe(1);
    expect(await repo.listRecent(1, 10)).toHaveLength(1);
  });

  it('answers questions: runs the tool and returns the result to the model', async () => {
    const repo = new InMemoryExpenseRepo();
    await repo.insert(1, [
      { description: 'kopi', amountIdr: 18_000, category: 'makan_minum', spentOn: '2026-12-10' },
    ]);
    const { llm, run } = setup(
      [
        callResponse('get_spending_summary', { period: 'this_month', category: 'makan_minum' }),
        textResponse('Bulan ini kamu habis Rp 18.000 buat makan.'),
      ],
      repo,
    );

    const result = await run('bulan ini habis berapa buat makan?');

    expect(result.reply).toBe('Bulan ini kamu habis Rp 18.000 buat makan.');
    expect(result.llmCalls).toBe(2);
    expect(result.usage).toEqual({ inputTokens: 30, outputTokens: 13 });

    const secondRequest = llm.requests[1];
    const toolReply = secondRequest?.messages.at(-1)?.parts[0]?.functionResponse;
    expect(toolReply?.name).toBe('get_spending_summary');
    expect(toolReply?.response).toMatchObject({ total_idr: 18_000 });
  });

  it('sends the model message back intact on the next turn', async () => {
    const first = callResponse('list_recent_expenses', {});
    first.message.parts[0] = { ...first.message.parts[0], thoughtSignature: 'sig-123' };
    const { llm, run } = setup([first, textResponse('Belum ada.')]);

    await run('tadi catat apa aja?');

    const history = llm.requests[1]?.messages ?? [];
    expect(history[1]?.role).toBe('model');
    expect(history[1]?.parts[0]?.thoughtSignature).toBe('sig-123');
  });

  it('returns bad model arguments as an error so the model can fix them', async () => {
    const { llm, run } = setup([
      callResponse('record_expenses', { items: [] }),
      textResponse('Nominalnya berapa?'),
    ]);

    const result = await run('kopi');

    expect(result.reply).toBe('Nominalnya berapa?');
    const toolReply = llm.requests[1]?.messages.at(-1)?.parts[0]?.functionResponse;
    expect(String(toolReply?.response.error)).toContain('Argumen tidak valid');
  });

  it('answers an unknown tool with an error instead of crashing', async () => {
    const { llm, run } = setup([callResponse('hapus_semua_data', {}), textResponse('Maaf, nggak bisa.')]);

    const result = await run('hapus semuanya');

    expect(result.reply).toBe('Maaf, nggak bisa.');
    const toolReply = llm.requests[1]?.messages.at(-1)?.parts[0]?.functionResponse;
    expect(String(toolReply?.response.error)).toContain('tidak ada');
  });

  it('stops after the step limit to avoid an endless loop', async () => {
    const loop = () => callResponse('list_recent_expenses', {});
    const { run } = setup([loop(), loop(), loop(), loop(), loop()]);

    const result = await run('muter terus');

    expect(result.llmCalls).toBe(4);
    expect(result.reply).toContain('terlalu rumit');
  });

  it('answers non-expense messages with text and no tools', async () => {
    const { run } = setup([textResponse('Aku cuma bantu soal pengeluaran ya.')]);
    const result = await run('ceritain lelucon');
    expect(result.reply).toBe('Aku cuma bantu soal pengeluaran ya.');
    expect(result.effects.saved).toHaveLength(0);
  });

  it('propagates storage errors instead of swallowing them', async () => {
    const brokenRepo: ExpenseRepo = {
      insert: async () => {
        throw new Error('db down');
      },
      listBetween: async () => [],
      listRecent: async () => [],
      deleteLast: async () => null,
    };
    const { run } = setup(
      [callResponse('record_expenses', { items: [{ description: 'kopi', amount_text: '18rb', category: 'makan_minum' }] })],
      brokenRepo,
    );
    await expect(run('kopi 18rb')).rejects.toThrow('db down');
  });

  it("another user cannot see this user's data through tools", async () => {
    const repo = new InMemoryExpenseRepo();
    await repo.insert(1, [
      { description: 'rahasia', amountIdr: 500_000, category: 'belanja', spentOn: '2026-12-10' },
    ]);
    const { llm, run } = setup([callResponse('get_spending_summary', { period: 'this_month' }), textResponse('Kosong.')], repo);

    await run('bulan ini habis berapa?', 2);

    const toolReply = llm.requests[1]?.messages.at(-1)?.parts[0]?.functionResponse;
    expect(toolReply?.response).toMatchObject({ total_idr: 0, transaction_count: 0 });
  });

  it("system prompt includes today's date and tools are declared", async () => {
    const { llm, run } = setup([textResponse('ok')]);
    await run('halo');
    const request = llm.requests[0];
    expect(request?.system).toContain('2026-12-12');
    expect(request?.tools.map((t) => t.name)).toEqual([
      'record_expenses',
      'get_spending_summary',
      'list_recent_expenses',
    ]);
  });
});
