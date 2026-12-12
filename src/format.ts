import { CATEGORY_LABEL } from './categories.js';
import type { Summary } from './summary.js';
import type { NewExpense } from './types.js';

export function formatRupiah(amount: number): string {
  return `Rp ${Math.round(amount)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

/** "2026-12-12" → "12 Des 2026" */
export function formatDate(date: string): string {
  const [y, m, d] = date.split('-');
  const month = MONTHS[Number(m) - 1];
  if (!y || !m || !d || !month) return date;
  return `${Number(d)} ${month} ${y}`;
}

export function formatExpenseLine(e: Pick<NewExpense, 'description' | 'amountIdr' | 'category' | 'spentOn'>): string {
  return `• ${e.description}: ${formatRupiah(e.amountIdr)} (${CATEGORY_LABEL[e.category]}, ${formatDate(e.spentOn)})`;
}

export function formatSummary(title: string, summary: Summary): string {
  if (summary.count === 0) return `${title}\nBelum ada pengeluaran.`;
  const lines = summary.byCategory.map(
    (c) => `  ${CATEGORY_LABEL[c.category]}: ${formatRupiah(c.totalIdr)} (${c.count}x)`,
  );
  return [`${title}`, `Total ${formatRupiah(summary.totalIdr)} dari ${summary.count} transaksi`, ...lines].join('\n');
}
