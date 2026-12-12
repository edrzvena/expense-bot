import { randomBytes } from 'node:crypto';
import type { NewExpense } from './types.js';

interface PendingEntry {
  userId: number;
  items: NewExpense[];
  expiresAt: number;
}

/**
 * Temporary store for expenses awaiting confirmation (in-memory, with a TTL).
 *
 * Limitation: lost on restart, and unsuitable for serverless deployments (each request
 * may run on a different instance). For those, replace it with persistent storage.
 */
export class PendingStore {
  private readonly entries = new Map<string, PendingEntry>();

  constructor(
    private readonly ttlMs = 10 * 60 * 1000,
    private readonly now: () => number = Date.now,
  ) {}

  create(userId: number, items: NewExpense[]): string {
    this.sweep();
    const id = randomBytes(6).toString('hex');
    this.entries.set(id, { userId, items, expiresAt: this.now() + this.ttlMs });
    return id;
  }

  /** Takes and removes an entry. Null when missing, expired, or owned by another user. */
  take(userId: number, id: string): NewExpense[] | null {
    const entry = this.entries.get(id);
    if (!entry || entry.userId !== userId) return null;
    this.entries.delete(id);
    return entry.expiresAt > this.now() ? entry.items : null;
  }

  private sweep(): void {
    const now = this.now();
    for (const [id, entry] of this.entries) {
      if (entry.expiresAt <= now) this.entries.delete(id);
    }
  }
}
