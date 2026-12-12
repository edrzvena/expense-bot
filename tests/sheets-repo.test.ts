import { describe, expect, it, vi } from 'vitest';
import { SheetsExpenseRepo } from '../src/db/sheets.js';

const URL = 'https://script.google.com/macros/s/abc/exec';
const SECRET = 'rahasia-panjang-123456';

const expense = (over: Record<string, unknown> = {}) => ({
  id: 1,
  userId: 1,
  description: 'kopi',
  amountIdr: 18_000,
  category: 'makan_minum',
  spentOn: '2026-12-12',
  createdAt: '2026-12-12T01:00:00.000Z',
  ...over,
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function setup(...responses: Array<Response | Error | (() => Promise<Response>)>) {
  const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => {
    const next = responses.shift();
    if (!next) throw new Error('fetch called more times than expected');
    if (next instanceof Error) throw next;
    if (typeof next === 'function') return next();
    return next;
  });
  const repo = new SheetsExpenseRepo({ url: URL, secret: SECRET, fetch: fetch as unknown as typeof globalThis.fetch });
  const body = (i = 0) => JSON.parse(String(fetch.mock.calls[i]![1]!.body));
  return { repo, fetch, body };
}

describe('SheetsExpenseRepo', () => {
  it('sends a JSON POST with secret, action, userId, and arguments', async () => {
    const { repo, fetch, body } = setup(
      json({ ok: true, data: [expense()] }),
      json({ ok: true, data: [] }),
      json({ ok: true, data: [] }),
      json({ ok: true, data: null }),
    );
    const item = { description: 'kopi', amountIdr: 18_000, category: 'makan_minum' as const, spentOn: '2026-12-12' };

    await repo.insert(1, [item]);
    await repo.listBetween(1, '2026-12-01', '2026-12-31', { category: 'transportasi' });
    await repo.listRecent(1, 5);
    await repo.deleteLast(1);

    expect(fetch.mock.calls[0]![0]).toBe(URL);
    expect(fetch.mock.calls[0]![1]).toMatchObject({ method: 'POST', redirect: 'follow' });
    expect(body(0)).toEqual({ secret: SECRET, action: 'insert', userId: 1, items: [item] });
    expect(body(1)).toEqual({
      secret: SECRET,
      action: 'listBetween',
      userId: 1,
      from: '2026-12-01',
      to: '2026-12-31',
      category: 'transportasi',
    });
    expect(body(2)).toEqual({ secret: SECRET, action: 'listRecent', userId: 1, limit: 5 });
    expect(body(3)).toEqual({ secret: SECRET, action: 'deleteLast', userId: 1 });
  });

  it('maps data to Expense', async () => {
    const { repo } = setup(json({ ok: true, data: [expense({ amountIdr: '18000', category: 'ngawur' })] }));
    expect(await repo.listRecent(1, 5)).toEqual([expense({ amountIdr: 18_000, category: 'lainnya' })]);
  });

  it('deleteLast returns null when data is null', async () => {
    const { repo } = setup(json({ ok: true, data: null }));
    expect(await repo.deleteLast(1)).toBeNull();
  });

  it('deleteLast returns the deleted entry', async () => {
    const { repo } = setup(json({ ok: true, data: expense({ description: 'roti' }) }));
    expect((await repo.deleteLast(1))?.description).toBe('roti');
  });

  it('ok:false → Error prefixed per action', async () => {
    const fail = () => json({ ok: false, error: 'unauthorized' });
    const { repo } = setup(fail(), fail(), fail());
    const item = { description: 'kopi', amountIdr: 1000, category: 'lainnya' as const, spentOn: '2026-12-12' };
    await expect(repo.insert(1, [item])).rejects.toThrow(/^Failed to save expenses: unauthorized/);
    await expect(repo.listRecent(1, 5)).rejects.toThrow(/^Failed to read expenses: unauthorized/);
    await expect(repo.deleteLast(1)).rejects.toThrow(/^Failed to delete expense: unauthorized/);
  });

  it('HTML response → clear deployment hint', async () => {
    const html = () => new Response('<!DOCTYPE html><html>Page not found</html>', { status: 200 });
    const { repo } = setup(html(), html());
    await expect(repo.listRecent(1, 5)).rejects.toThrow(/Apps Script response is not JSON/);
  });

  it('rejects a JSON response with the wrong shape', async () => {
    const { repo } = setup(json({ ok: true, data: [{ id: 'x' }] }), json({ ok: true, data: [{ id: 'x' }] }));
    await expect(repo.listRecent(1, 5)).rejects.toThrow(/^Failed to read expenses:/);
  });

  it('non-2xx HTTP → error includes the status', async () => {
    const { repo } = setup(new Response('x', { status: 500 }), new Response('x', { status: 500 }));
    await expect(repo.listRecent(1, 5)).rejects.toThrow(/HTTP 500/);
  });

  it('retries reads once on network failure', async () => {
    const { repo, fetch } = setup(new TypeError('fetch failed'), json({ ok: true, data: [expense()] }));
    expect(await repo.listRecent(1, 5)).toHaveLength(1);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('reads give up after two failures', async () => {
    const { repo, fetch } = setup(new TypeError('fetch failed'), new TypeError('fetch failed'));
    await expect(repo.listBetween(1, '2026-12-01', '2026-12-31')).rejects.toThrow(/^Failed to read expenses:/);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('does not retry writes, to avoid duplicates', async () => {
    const { repo, fetch } = setup(new TypeError('fetch failed'), new TypeError('fetch failed'));
    const item = { description: 'kopi', amountIdr: 1000, category: 'lainnya' as const, spentOn: '2026-12-12' };
    await expect(repo.insert(1, [item])).rejects.toThrow(/^Failed to save expenses:/);
    await expect(repo.deleteLast(1)).rejects.toThrow(/^Failed to delete expense:/);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('timeout aborts a hanging request', async () => {
    const fetch = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
        }),
    );
    const repo = new SheetsExpenseRepo({
      url: URL,
      secret: SECRET,
      fetch: fetch as unknown as typeof globalThis.fetch,
      timeoutMs: 20,
    });
    await expect(repo.deleteLast(1)).rejects.toThrow(/^Failed to delete expense: timed out after 20 ms/);
    expect(fetch.mock.calls[0]![1]!.signal).toBeInstanceOf(AbortSignal);
  });

  it('never puts the secret in error messages', async () => {
    const { repo } = setup(
      json({ ok: false, error: `bad_request: ${SECRET}` }),
      new Response(`<html>${SECRET}</html>`),
      new Response(`<html>${SECRET}</html>`),
    );
    const err1 = await repo.deleteLast(1).catch((e: Error) => e);
    const err2 = await repo.listRecent(1, 5).catch((e: Error) => e);
    expect(String(err1)).not.toContain(SECRET);
    expect(String(err2)).not.toContain(SECRET);
  });
});
