import { runAgent, type AgentResult } from './agent.js';
import { jakartaDate, periodRange } from './dates.js';
import type { ExpenseRepo } from './db/repo.js';
import { formatExpenseLine, formatRupiah, formatSummary } from './format.js';
import { LlmError } from './llm/errors.js';
import type { LlmClient } from './llm/types.js';
import { noopLogger, type Logger } from './logger.js';
import type { PendingStore } from './pending.js';
import { summarize } from './summary.js';
import type { NewExpense } from './types.js';

export const MAX_INPUT_CHARS = 500;

export interface BotReply {
  text: string;
  /** When set, the bot shows Save/Cancel buttons for expenses awaiting confirmation. */
  confirmId?: string;
}

export interface ServiceDeps {
  llm: LlmClient;
  repo: ExpenseRepo;
  pending: PendingStore;
  confirmAboveIdr: number;
  now?: () => Date;
  logger?: Logger;
}

const EXPIRED_REPLY = 'Konfirmasi ini sudah kedaluwarsa atau nggak ketemu. Kirim ulang pengeluarannya ya.';

/** Bot logic without Telegram concerns, so it can be tested directly. */
export class ExpenseService {
  private readonly logger: Logger;
  private readonly now: () => Date;

  constructor(private readonly deps: ServiceDeps) {
    this.logger = deps.logger ?? noopLogger;
    this.now = deps.now ?? (() => new Date());
  }

  async handleText(userId: number, text: string): Promise<BotReply> {
    const trimmed = text.trim();
    if (!trimmed) return { text: 'Pesannya kosong. Coba tulis, misalnya "kopi 18rb".' };
    if (trimmed.length > MAX_INPUT_CHARS) {
      return { text: `Pesannya kepanjangan, maksimal ${MAX_INPUT_CHARS} karakter.` };
    }

    const started = Date.now();
    try {
      const result = await runAgent(
        {
          llm: this.deps.llm,
          repo: this.deps.repo,
          confirmAboveIdr: this.deps.confirmAboveIdr,
          now: this.now,
          logger: this.logger,
        },
        { userId, text: trimmed },
      );
      this.logger.info('message handled', {
        userId,
        llmCalls: result.llmCalls,
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
        saved: result.effects.saved.length,
        needsConfirmation: result.effects.needsConfirmation.length,
        rejected: result.effects.rejected.length,
        ms: Date.now() - started,
      });
      return this.composeReply(userId, result);
    } catch (error) {
      this.logger.error('message failed', {
        userId,
        kind: error instanceof LlmError ? error.kind : 'internal',
        error: error instanceof Error ? error.message : String(error),
      });
      return { text: describeError(error) };
    }
  }

  async confirm(userId: number, pendingId: string): Promise<string> {
    const items = this.deps.pending.take(userId, pendingId);
    if (!items) return EXPIRED_REPLY;
    try {
      const saved = await this.deps.repo.insert(userId, items);
      return ['✅ Tercatat:', ...saved.map(formatExpenseLine)].join('\n');
    } catch (error) {
      this.logger.error('confirm failed', { userId, error: String(error) });
      return 'Gagal menyimpan. Kirim ulang pengeluarannya ya.';
    }
  }

  cancel(userId: number, pendingId: string): string {
    return this.deps.pending.take(userId, pendingId) ? '❌ Dibatalkan.' : EXPIRED_REPLY;
  }

  async recap(userId: number): Promise<string> {
    try {
      const now = this.now();
      const today = periodRange('today', now);
      const week = periodRange('this_week', now);
      const month = periodRange('this_month', now);

      // One query for the widest range, then filtered per period in memory.
      const from = week.from < month.from ? week.from : month.from;
      const rows = await this.deps.repo.listBetween(userId, from, jakartaDate(now));

      const inRange = (r: { spentOn: string }, range: { from: string; to: string }) =>
        r.spentOn >= range.from && r.spentOn <= range.to;
      const todaySum = summarize(rows.filter((r) => inRange(r, today)));
      const weekSum = summarize(rows.filter((r) => inRange(r, week)));
      const monthSum = summarize(rows.filter((r) => inRange(r, month)));

      return [
        '📊 Rekap pengeluaran',
        `Hari ini: ${formatRupiah(todaySum.totalIdr)} (${todaySum.count}x)`,
        `Minggu ini: ${formatRupiah(weekSum.totalIdr)} (${weekSum.count}x)`,
        `Bulan ini: ${formatRupiah(monthSum.totalIdr)} (${monthSum.count}x)`,
        '',
        formatSummary('Bulan ini per kategori:', monthSum),
      ].join('\n');
    } catch (error) {
      this.logger.error('recap failed', { userId, error: String(error) });
      return describeError(error);
    }
  }

  async deleteLast(userId: number): Promise<string> {
    try {
      const deleted = await this.deps.repo.deleteLast(userId);
      return deleted
        ? `🗑️ Dihapus:\n${formatExpenseLine(deleted)}`
        : 'Belum ada pengeluaran yang bisa dihapus.';
    } catch (error) {
      this.logger.error('delete failed', { userId, error: String(error) });
      return describeError(error);
    }
  }

  private composeReply(userId: number, result: AgentResult): BotReply {
    const { saved, needsConfirmation, rejected } = result.effects;
    const hasEffects = saved.length + needsConfirmation.length + rejected.length > 0;

    if (!hasEffects) {
      return { text: result.reply ?? 'Maaf, aku nggak bisa jawab itu. Coba tulis ulang.' };
    }

    const lines: string[] = [];
    if (saved.length > 0) lines.push('✅ Tercatat:', ...saved.map(formatExpenseLine));

    let confirmId: string | undefined;
    if (needsConfirmation.length > 0) {
      const items: NewExpense[] = needsConfirmation.map((p) => p.item);
      confirmId = this.deps.pending.create(userId, items);
      if (lines.length > 0) lines.push('');
      lines.push('⚠️ Cek dulu sebelum disimpan:');
      for (const p of needsConfirmation) {
        lines.push(formatExpenseLine(p.item), `  ↳ ${p.reasons.join('; ')}`);
      }
    }

    if (rejected.length > 0) {
      if (lines.length > 0) lines.push('');
      lines.push('❌ Nggak bisa dicatat:', ...rejected.map((r) => `• ${r.description}: ${r.reason}`));
    }

    return confirmId ? { text: lines.join('\n'), confirmId } : { text: lines.join('\n') };
  }
}

function describeError(error: unknown): string {
  if (error instanceof LlmError) {
    if (error.kind === 'rate_limit') return 'Kuota AI lagi penuh. Coba lagi sebentar ya.';
    if (error.kind === 'unavailable') return 'AI lagi nggak bisa dihubungi. Coba lagi sebentar ya.';
    return 'AI nggak bisa memproses pesan ini. Coba tulis ulang.';
  }
  return 'Ada masalah di sistem. Coba lagi nanti ya.';
}
