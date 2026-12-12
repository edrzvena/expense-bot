import type { Category } from './categories.js';
import type { Expense } from './types.js';

export interface CategoryTotal {
  category: Category;
  totalIdr: number;
  count: number;
}

export interface Summary {
  totalIdr: number;
  count: number;
  /** Sorted by total, largest first. */
  byCategory: CategoryTotal[];
}

export function summarize(expenses: readonly Expense[]): Summary {
  const byCategory = new Map<Category, CategoryTotal>();
  let totalIdr = 0;

  for (const e of expenses) {
    totalIdr += e.amountIdr;
    const entry = byCategory.get(e.category) ?? { category: e.category, totalIdr: 0, count: 0 };
    entry.totalIdr += e.amountIdr;
    entry.count += 1;
    byCategory.set(e.category, entry);
  }

  return {
    totalIdr,
    count: expenses.length,
    byCategory: [...byCategory.values()].sort((a, b) => b.totalIdr - a.totalIdr),
  };
}
