import type { Category } from '../categories.js';
import type { Expense, NewExpense } from '../types.js';
import { MAX_ROWS, type ExpenseRepo } from './repo.js';

interface Row extends Expense {
  deleted: boolean;
}

/** In-memory implementation for tests and evals. Mirrors the Google Sheets repo (apps-script/Code.gs). */
export class InMemoryExpenseRepo implements ExpenseRepo {
  private rows: Row[] = [];
  private nextId = 1;

  async insert(userId: number, items: readonly NewExpense[]): Promise<Expense[]> {
    const created = items.map<Row>((item) => ({
      ...item,
      id: this.nextId++,
      userId,
      createdAt: new Date().toISOString(),
      deleted: false,
    }));
    this.rows.push(...created);
    return created.map(toExpense);
  }

  async listBetween(
    userId: number,
    from: string,
    to: string,
    opts: { category?: Category } = {},
  ): Promise<Expense[]> {
    return this.rows
      .filter(
        (r) =>
          r.userId === userId &&
          !r.deleted &&
          r.spentOn >= from &&
          r.spentOn <= to &&
          (opts.category === undefined || r.category === opts.category),
      )
      .sort(byNewest)
      .slice(0, MAX_ROWS)
      .map(toExpense);
  }

  async listRecent(userId: number, limit: number): Promise<Expense[]> {
    return this.rows
      .filter((r) => r.userId === userId && !r.deleted)
      .sort((a, b) => b.id - a.id)
      .slice(0, limit)
      .map(toExpense);
  }

  async deleteLast(userId: number): Promise<Expense | null> {
    const last = this.rows
      .filter((r) => r.userId === userId && !r.deleted)
      .sort((a, b) => b.id - a.id)[0];
    if (!last) return null;
    last.deleted = true;
    return toExpense(last);
  }
}

function byNewest(a: Row, b: Row): number {
  if (a.spentOn !== b.spentOn) return a.spentOn < b.spentOn ? 1 : -1;
  return b.id - a.id;
}

function toExpense({ deleted: _deleted, ...expense }: Row): Expense {
  return expense;
}
