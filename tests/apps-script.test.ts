import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const SCRIPT = readFileSync(new URL('../apps-script/Code.gs', import.meta.url), 'utf8');
const SECRET = 'rahasia-panjang-123456';
const HEADER = ['id', 'user_id', 'description', 'amount_idr', 'category', 'spent_on', 'created_at', 'deleted_at'];

/**
 * Minimal fake of the Apps Script API. The sheet is an array of rows (row 1 = header).
 * Like Google Sheets, a leading apostrophe is not returned by getValues().
 */
function loadScript(opts: { rows?: unknown[][]; props?: Record<string, string> } = {}) {
  const state = {
    rows: opts.rows ? opts.rows.map((r) => [...r]) : null as unknown[][] | null,
    // Like real Sheets: a new tab has 1000 rows, and getRange does not add rows.
    maxRows: Math.max(1000, opts.rows?.length ?? 0),
    lockWaitMs: [] as number[],
    props: { SECRET, ...opts.props } as Record<string, string>,
    formats: [] as string[],
    waits: 0,
    releases: 0,
    breakWrites: false,
  };

  const write = (row: number, col: number, values: unknown[][]) => {
    if (state.breakWrites) throw new Error('disk full');
    const rows = state.rows!;
    values.forEach((vals, i) => {
      const r = row - 1 + i;
      if (r >= state.maxRows) {
        throw new Error('The coordinates of the range are outside the dimensions of the sheet.');
      }
      while (rows.length <= r) rows.push(Array(HEADER.length).fill(''));
      vals.forEach((v, j) => {
        rows[r]![col - 1 + j] = v;
      });
    });
  };

  const sheet = {
    getLastRow: () => state.rows!.length,
    getMaxRows: () => state.maxRows,
    insertRowsAfter: (after: number, howMany: number) => {
      expect(after).toBe(state.maxRows);
      state.maxRows += howMany;
    },
    getDataRange: () => ({
      getValues: () =>
        state.rows!.length === 0
          ? [['']]
          : state.rows!.map((r) => r.map((v) => (typeof v === 'string' && v.startsWith("'") ? v.slice(1) : v))),
    }),
    getRange: (a: string | number, col?: number, numRows?: number, numCols?: number) => {
      if (typeof a === 'string') {
        return { setNumberFormat: (f: string) => state.formats.push(`${a}=${f}`) };
      }
      return {
        setValues: (values: unknown[][]) => {
          if (values.length !== numRows || values.some((v) => v.length !== numCols)) {
            throw new Error('range size mismatch');
          }
          write(a, col!, values);
        },
        setValue: (value: unknown) => write(a, col!, [[value]]),
        setNumberFormat: (f: string) => {
          if (a + (numRows ?? 1) - 1 > state.maxRows) throw new Error('range outside the sheet');
          state.formats.push(`R${a}C${col}x${numRows}x${numCols}=${f}`);
        },
      };
    },
  };

  const sandbox: Record<string, unknown> = {
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ({
        getSheetByName: (name: string) => (name === 'expenses' && state.rows ? sheet : null),
        insertSheet: (name: string) => {
          if (name !== 'expenses') throw new Error(`unexpected sheet name: ${name}`);
          state.rows = [];
          return sheet;
        },
      }),
    },
    LockService: {
      getScriptLock: () => ({
        waitLock: (ms: number) => {
          state.waits++;
          state.lockWaitMs.push(ms);
        },
        releaseLock: () => void state.releases++,
      }),
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k: string) => state.props[k] ?? null,
        setProperty: (k: string, v: string) => {
          state.props[k] = String(v);
        },
      }),
    },
    ContentService: {
      MimeType: { JSON: 'JSON' },
      createTextOutput: (content: string) => {
        const out = { mime: '', getContent: () => content, setMimeType: (m: string) => ((out.mime = m), out) };
        return out;
      },
    },
    Utilities: {
      formatDate: (date: Date, tz: string, fmt: string) => {
        expect(fmt).toBe('yyyy-MM-dd');
        return new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(date);
      },
    },
  };
  vm.runInNewContext(SCRIPT, sandbox);

  const raw = (contents: string) => {
    const out = (sandbox.doPost as (e: unknown) => { getContent(): string; mime: string })({
      postData: { contents },
    });
    expect(out.mime).toBe('JSON');
    return JSON.parse(out.getContent());
  };
  const call = (body: Record<string, unknown>) => raw(JSON.stringify(body));
  const as = (userId: unknown, action: string, args: Record<string, unknown> = {}) =>
    call({ secret: SECRET, action, userId, ...args });

  return { state, raw, call, as };
}

const item = (over: Record<string, unknown> = {}) => ({
  description: 'kopi',
  amountIdr: 18_000,
  category: 'makan_minum',
  spentOn: '2026-12-12',
  ...over,
});

describe('Apps Script Code.gs', () => {
  it('rejects a wrong secret', () => {
    const { call } = loadScript();
    expect(call({ secret: 'salah', action: 'listRecent', userId: 1, limit: 5 })).toEqual({
      ok: false,
      error: 'unauthorized',
    });
  });

  it('stays unauthorized when the SECRET Script Property is not set', () => {
    const { call } = loadScript({ props: { SECRET: '' } });
    expect(call({ secret: '', action: 'listRecent', userId: 1, limit: 5 })).toEqual({
      ok: false,
      error: 'unauthorized',
    });
  });

  it('insert keeps working after the sheet fills 1000 rows', () => {
    const filled = Array.from({ length: 999 }, (_, i) => [
      i + 1, 1, 'lama', 1000, 'lainnya', '2026-01-01', '2026-01-01T00:00:00.000Z', '',
    ]);
    const { state, as } = loadScript({ rows: [HEADER, ...filled] });
    const res = as(1, 'insert', { items: [item({ description: 'a' }), item({ description: 'b' })] });
    expect(res.ok).toBe(true);
    expect(state.rows).toHaveLength(1002);
    expect(state.maxRows).toBeGreaterThanOrEqual(1002);
  });

  it('newly written rows are formatted as plain text', () => {
    const { state, as } = loadScript({ rows: [HEADER] });
    as(1, 'insert', { items: [item(), item()] });
    expect(state.formats).toEqual(expect.arrayContaining(['R2C3x2x1=@', 'R2C6x2x3=@']));
  });

  it('lock waits at most 5 seconds so the script answers before the bot times out', () => {
    const { state, as } = loadScript();
    as(1, 'insert', { items: [item()] });
    as(1, 'deleteLast');
    expect(state.lockWaitMs.length).toBe(2);
    expect(Math.max(...state.lockWaitMs)).toBeLessThanOrEqual(5000);
  });

  it('creates the expenses tab + header on first use', () => {
    const { state, as } = loadScript();
    expect(as(1, 'insert', { items: [item()] }).ok).toBe(true);
    expect(state.rows![0]).toEqual(HEADER);
    expect(state.formats).toEqual(expect.arrayContaining(['C:C=@', 'F:H=@']));
  });

  it('insert returns Expenses with sequential ids', () => {
    const { state, as } = loadScript();
    const first = as(1, 'insert', { items: [item(), item({ description: 'roti' })] });
    expect(first.ok).toBe(true);
    expect(first.data.map((e: { id: number }) => e.id)).toEqual([1, 2]);
    expect(first.data[0]).toEqual({
      id: 1,
      userId: 1,
      description: 'kopi',
      amountIdr: 18_000,
      category: 'makan_minum',
      spentOn: '2026-12-12',
      createdAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    });
    expect(state.props.NEXT_ID).toBe('3');
    expect(as(2, 'insert', { items: [item()] }).data[0].id).toBe(3);
  });

  it('ids do not collide with existing rows even without NEXT_ID', () => {
    const { as } = loadScript({
      rows: [HEADER, [7, 1, 'lama', 5000, 'lainnya', '2026-12-01', '2026-12-01T00:00:00.000Z', '']],
    });
    expect(as(1, 'insert', { items: [item()] }).data[0].id).toBe(8);
  });

  it("each user's data is isolated", () => {
    const { as } = loadScript();
    as(1, 'insert', { items: [item({ description: 'punya user 1' })] });
    as(2, 'insert', { items: [item({ description: 'punya user 2', amountIdr: 99_000 })] });

    const recent1 = as(1, 'listRecent', { limit: 10 }).data;
    expect(recent1.map((e: { description: string }) => e.description)).toEqual(['punya user 1']);
    const between2 = as(2, 'listBetween', { from: '2026-12-01', to: '2026-12-31' }).data;
    expect(between2.map((e: { description: string }) => e.description)).toEqual(['punya user 2']);
  });

  it('listBetween filters by date + category, newest date first, then highest id', () => {
    const { as } = loadScript();
    as(1, 'insert', {
      items: [
        item({ spentOn: '2026-11-30' }),
        item({ spentOn: '2026-12-05', description: 'a' }),
        item({ spentOn: '2026-12-06', category: 'transportasi' }),
        item({ spentOn: '2026-12-05', description: 'b' }),
      ],
    });
    const all = as(1, 'listBetween', { from: '2026-12-01', to: '2026-12-31' }).data;
    expect(all.map((e: { spentOn: string; description: string }) => `${e.spentOn} ${e.description}`)).toEqual([
      '2026-12-06 kopi',
      '2026-12-05 b',
      '2026-12-05 a',
    ]);
    const transport = as(1, 'listBetween', { from: '2026-12-01', to: '2026-12-31', category: 'transportasi' }).data;
    expect(transport).toHaveLength(1);
  });

  it('listRecent sorts by highest id and respects the limit', () => {
    const { as } = loadScript();
    as(1, 'insert', { items: [item({ description: 'a' }), item({ description: 'b' }), item({ description: 'c' })] });
    const recent = as(1, 'listRecent', { limit: 2 }).data;
    expect(recent.map((e: { description: string }) => e.description)).toEqual(['c', 'b']);
  });

  it("deleteLast soft-deletes only that user's rows, repeatedly until null", () => {
    const { state, as } = loadScript();
    as(1, 'insert', { items: [item({ description: 'a' }), item({ description: 'b' })] });
    as(2, 'insert', { items: [item({ description: 'milik user 2' })] });

    expect(as(1, 'deleteLast').data.description).toBe('b');
    expect(state.rows).toHaveLength(4);
    expect(String(state.rows![2]![7])).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(as(1, 'listRecent', { limit: 10 }).data.map((e: { description: string }) => e.description)).toEqual([
      'a',
    ]);
    expect(as(1, 'deleteLast').data.description).toBe('a');
    expect(as(1, 'deleteLast')).toEqual({ ok: true, data: null });
    expect(as(2, 'listRecent', { limit: 10 }).data).toHaveLength(1);
  });

  it.each(['=IMPORTDATA("x")', '+1', '-5', '@a'])('formula-like description %s is stored as text', (desc) => {
    const { state, as } = loadScript();
    const saved = as(1, 'insert', { items: [item({ description: desc })] }).data[0];
    expect(state.rows![1]![2]).toBe(`'${desc}`);
    expect(saved.description).toBe(desc);
    expect(as(1, 'listRecent', { limit: 1 }).data[0].description).toBe(desc);
  });

  it('normalizes manually edited cells', () => {
    const { as } = loadScript({
      rows: [
        HEADER,
        ['', '', '', '', '', '', '', ''],
        [3, '1', 'diedit', '25000', 'belanja', new Date('2026-12-04T18:30:00Z'), '2026-12-05T01:00:00.000Z', ''],
      ],
    });
    const rows = as(1, 'listBetween', { from: '2026-12-01', to: '2026-12-31' }).data;
    expect(rows).toEqual([
      {
        id: 3,
        userId: 1,
        description: 'diedit',
        amountIdr: 25_000,
        category: 'belanja',
        spentOn: '2026-12-05',
        createdAt: '2026-12-05T01:00:00.000Z',
      },
    ]);
  });

  it('rejects an unknown action', () => {
    const { as } = loadScript();
    expect(as(1, 'dropTable').error).toMatch(/^bad_request:/);
  });

  it('rejects a non-numeric userId', () => {
    const { as } = loadScript();
    expect(as('1 OR 1=1', 'listRecent', { limit: 5 }).error).toMatch(/^bad_request:/);
  });

  it('rejects invalid insert items', () => {
    const { as } = loadScript();
    expect(as(1, 'insert', { items: [item({ amountIdr: -1 })] }).error).toMatch(/^bad_request:/);
    expect(as(1, 'insert', { items: [item({ spentOn: '12/12/2026' })] }).error).toMatch(/^bad_request:/);
    expect(as(1, 'insert', { items: [] }).error).toMatch(/^bad_request:/);
  });

  it('answers a non-JSON body with JSON', () => {
    const { raw } = loadScript();
    expect(raw('<<bukan json>>').error).toMatch(/^bad_request:/);
  });

  it('locks for insert and deleteLast and always releases, even on failure', () => {
    const { state, as } = loadScript();
    as(1, 'insert', { items: [item()] });
    as(1, 'deleteLast');
    expect(state.waits).toBe(2);
    expect(state.releases).toBe(2);

    state.breakWrites = true;
    const failed = as(1, 'insert', { items: [item()] });
    expect(failed.ok).toBe(false);
    expect(failed.error).toMatch(/^internal:/);
    expect(state.waits).toBe(3);
    expect(state.releases).toBe(3);
  });
});
