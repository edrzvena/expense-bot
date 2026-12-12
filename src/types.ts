import type { Category } from './categories.js';

export interface NewExpense {
  description: string;
  amountIdr: number;
  category: Category;
  /** Date the expense happened, YYYY-MM-DD (Asia/Jakarta time zone). */
  spentOn: string;
}

export interface Expense extends NewExpense {
  id: number;
  /** Telegram user ID of the owner. */
  userId: number;
  createdAt: string;
}
