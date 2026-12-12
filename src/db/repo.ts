import type { Category } from '../categories.js';
import type { Expense, NewExpense } from '../types.js';

/** Row limit per query. When reached, the result is treated as truncated. */
export const MAX_ROWS = 5000;

/**
 * Expense data access. Every method MUST take a userId and may only touch that
 * user's data: this is the only layer that isolates users from each other.
 */
export interface ExpenseRepo {
  insert(userId: number, items: readonly NewExpense[]): Promise<Expense[]>;
  listBetween(
    userId: number,
    from: string,
    to: string,
    opts?: { category?: Category },
  ): Promise<Expense[]>;
  listRecent(userId: number, limit: number): Promise<Expense[]>;
  /** Soft-deletes the user's latest entry. Returns null when there is none. */
  deleteLast(userId: number): Promise<Expense | null>;
}
