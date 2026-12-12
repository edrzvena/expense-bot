import { describe, expect, it } from 'vitest';
import { formatDate, formatExpenseLine, formatRupiah, formatSummary } from '../src/format.js';
import { summarize } from '../src/summary.js';
import type { Expense } from '../src/types.js';

const expense = (over: Partial<Expense> = {}): Expense => ({
  id: 1,
  userId: 1,
  description: 'kopi',
  amountIdr: 18_000,
  category: 'makan_minum',
  spentOn: '2026-12-12',
  createdAt: '2026-12-12T03:00:00Z',
  ...over,
});

describe('format', () => {
  it('formatRupiah uses dots as thousands separators', () => {
    expect(formatRupiah(0)).toBe('Rp 0');
    expect(formatRupiah(18_000)).toBe('Rp 18.000');
    expect(formatRupiah(1_250_000)).toBe('Rp 1.250.000');
  });

  it('formatDate', () => {
    expect(formatDate('2026-12-02')).toBe('2 Des 2026');
  });

  it('formatExpenseLine', () => {
    expect(formatExpenseLine(expense())).toBe('• kopi: Rp 18.000 (Makan & minum, 12 Des 2026)');
  });
});

describe('summarize', () => {
  it('sums totals and sorts categories largest first', () => {
    const summary = summarize([
      expense({ amountIdr: 18_000 }),
      expense({ id: 2, amountIdr: 50_000, category: 'transportasi' }),
      expense({ id: 3, amountIdr: 7_000 }),
    ]);
    expect(summary.totalIdr).toBe(75_000);
    expect(summary.count).toBe(3);
    expect(summary.byCategory).toEqual([
      { category: 'transportasi', totalIdr: 50_000, count: 1 },
      { category: 'makan_minum', totalIdr: 25_000, count: 2 },
    ]);
  });

  it('formatSummary handles empty data', () => {
    expect(formatSummary('Judul', summarize([]))).toBe('Judul\nBelum ada pengeluaran.');
  });
});
