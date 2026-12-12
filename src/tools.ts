import { z } from 'zod';
import { amountAppearsInText, parseAmount } from './amount.js';
import { CATEGORIES, isCategory, type Category } from './categories.js';
import { PERIODS, daysBetween, isValidDate, jakartaDate, periodRange, type DateRange } from './dates.js';
import { MAX_ROWS, type ExpenseRepo } from './db/repo.js';
import { formatRupiah } from './format.js';
import type { ToolDeclaration } from './llm/types.js';
import { summarize } from './summary.js';
import type { Expense, NewExpense } from './types.js';

/** Invalid input from the model. The message is returned to the model so it can correct itself. */
export class ToolInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolInputError';
  }
}

export interface PendingItem {
  item: NewExpense;
  reasons: string[];
}

export interface Rejection {
  description: string;
  reason: string;
}

/** Recording outcomes collected by the tool. The bot uses them to reply deterministically. */
export interface RecordEffects {
  saved: Expense[];
  needsConfirmation: PendingItem[];
  rejected: Rejection[];
}

export interface ToolContext {
  userId: number;
  /** The user's original message, used to verify the amounts the model claims. */
  userText: string;
  now: Date;
  repo: ExpenseRepo;
  confirmAboveIdr: number;
  effects: RecordEffects;
}

export interface Tool {
  declaration: ToolDeclaration;
  /** When true, the turn ends after this tool succeeds (no second LLM call). */
  endsTurn?: boolean;
  run(args: unknown, ctx: ToolContext): Promise<Record<string, unknown>>;
}

function parseArgs<T extends z.ZodType>(schema: T, args: unknown): z.infer<T> {
  const parsed = schema.safeParse(args);
  if (!parsed.success) {
    const detail = parsed.error.issues.map((i) => `${i.path.join('.') || 'args'}: ${i.message}`).join('; ');
    throw new ToolInputError(`Argumen tidak valid: ${detail}`);
  }
  return parsed.data;
}

// ---------------------------------------------------------------------------
// record_expenses
// ---------------------------------------------------------------------------

const recordArgs = z.object({
  items: z
    .array(
      z.object({
        description: z.string().min(1).max(200),
        amount_text: z.string().min(1).max(40),
        category: z.string(),
        spent_on: z.string().optional(),
      }),
    )
    .min(1)
    .max(20),
});

type RawItem = z.infer<typeof recordArgs>['items'][number];

export type Evaluation =
  | { kind: 'ready'; item: NewExpense }
  | { kind: 'confirm'; item: NewExpense; reasons: string[] }
  | { kind: 'rejected'; description: string; reason: string };

const OLD_DATE_DAYS = 31;

/**
 * Decides what happens to one expense item using fixed rules (no LLM):
 * rejected, needs confirmation, or saved right away.
 */
export function evaluateItem(
  raw: RawItem,
  input: { userText: string; today: string; confirmAboveIdr: number },
): Evaluation {
  const description = raw.description.replace(/\s+/g, ' ').trim().slice(0, 200) || 'pengeluaran';

  const amountIdr = parseAmount(raw.amount_text);
  if (amountIdr === null) {
    return {
      kind: 'rejected',
      description,
      reason: `nominal "${raw.amount_text}" nggak kebaca. Tulis kayak 18rb, 23k, atau 1,5jt`,
    };
  }

  const spentOn = raw.spent_on?.trim() ? raw.spent_on.trim() : input.today;
  if (!isValidDate(spentOn)) {
    return { kind: 'rejected', description, reason: 'tanggalnya nggak valid' };
  }
  if (spentOn > input.today) {
    return { kind: 'rejected', description, reason: 'tanggalnya di masa depan' };
  }

  const category: Category = isCategory(raw.category) ? raw.category : 'lainnya';
  const item: NewExpense = { description, amountIdr, category, spentOn };

  const reasons: string[] = [];
  if (!amountAppearsInText(amountIdr, input.userText)) {
    reasons.push('nominalnya nggak ketemu di pesanmu, cek lagi');
  }
  if (amountIdr >= input.confirmAboveIdr) {
    reasons.push(`nominal besar (mulai ${formatRupiah(input.confirmAboveIdr)})`);
  }
  if (daysBetween(spentOn, input.today) > OLD_DATE_DAYS) {
    reasons.push('tanggalnya sudah lebih dari sebulan lalu');
  }

  return reasons.length > 0 ? { kind: 'confirm', item, reasons } : { kind: 'ready', item };
}

const recordExpensesTool: Tool = {
  endsTurn: true,
  declaration: {
    name: 'record_expenses',
    description:
      'Catat satu atau lebih pengeluaran yang SUDAH terjadi dan disebut user. Jangan dipakai untuk pertanyaan.',
    parameters: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          description: 'Daftar pengeluaran. Masukkan semua yang disebut user dalam satu panggilan.',
          items: {
            type: 'object',
            properties: {
              description: { type: 'string', description: "Nama singkat pengeluaran, mis. 'kopi', 'gojek ke kantor'." },
              amount_text: {
                type: 'string',
                description:
                  "Nominal PERSIS seperti ditulis user, mis. '18rb', '23k', '1,5jt', '25.000'. Jangan dihitung atau diubah.",
              },
              category: { type: 'string', enum: CATEGORIES, description: 'Kategori yang paling cocok.' },
              spent_on: {
                type: 'string',
                description:
                  "Tanggal kejadian format YYYY-MM-DD, hanya kalau user menyebut hari lain (kemarin, tanggal tertentu). Kosongkan kalau hari ini.",
              },
            },
            required: ['description', 'amount_text', 'category'],
          },
        },
      },
      required: ['items'],
    },
  },
  async run(args, ctx) {
    const { items } = parseArgs(recordArgs, args);
    const today = jakartaDate(ctx.now);

    const ready: NewExpense[] = [];
    for (const raw of items) {
      const result = evaluateItem(raw, {
        userText: ctx.userText,
        today,
        confirmAboveIdr: ctx.confirmAboveIdr,
      });
      if (result.kind === 'ready') ready.push(result.item);
      else if (result.kind === 'confirm') ctx.effects.needsConfirmation.push({ item: result.item, reasons: result.reasons });
      else ctx.effects.rejected.push({ description: result.description, reason: result.reason });
    }

    if (ready.length > 0) {
      ctx.effects.saved.push(...(await ctx.repo.insert(ctx.userId, ready)));
    }

    return {
      saved: ready.length,
      needs_confirmation: ctx.effects.needsConfirmation.length,
      rejected: ctx.effects.rejected.length,
    };
  },
};

// ---------------------------------------------------------------------------
// get_spending_summary
// ---------------------------------------------------------------------------

const MAX_CUSTOM_RANGE_DAYS = 366;

const summaryArgs = z.object({
  period: z.enum([...PERIODS, 'custom']),
  from: z.string().optional(),
  to: z.string().optional(),
  category: z.string().optional(),
});

function resolveRange(args: z.infer<typeof summaryArgs>, now: Date): DateRange {
  if (args.period !== 'custom') return periodRange(args.period, now);

  const { from, to } = args;
  if (!from || !to || !isValidDate(from) || !isValidDate(to)) {
    throw new ToolInputError('period=custom butuh from dan to dengan format YYYY-MM-DD.');
  }
  if (from > to) throw new ToolInputError('from tidak boleh setelah to.');
  if (daysBetween(from, to) > MAX_CUSTOM_RANGE_DAYS) {
    throw new ToolInputError(`Rentang maksimal ${MAX_CUSTOM_RANGE_DAYS} hari.`);
  }
  return { from, to };
}

const getSpendingSummaryTool: Tool = {
  declaration: {
    name: 'get_spending_summary',
    description:
      'Total pengeluaran user pada suatu periode, dipecah per kategori. Pakai untuk pertanyaan seperti "bulan ini habis berapa?" atau "berapa buat makan minggu ini?".',
    parameters: {
      type: 'object',
      properties: {
        period: {
          type: 'string',
          enum: [...PERIODS, 'custom'],
          description: "Periode. Pakai 'custom' bersama from dan to untuk rentang tanggal tertentu.",
        },
        from: { type: 'string', description: 'Tanggal awal YYYY-MM-DD (hanya untuk custom).' },
        to: { type: 'string', description: 'Tanggal akhir YYYY-MM-DD (hanya untuk custom).' },
        category: { type: 'string', enum: CATEGORIES, description: 'Opsional: batasi ke satu kategori.' },
      },
      required: ['period'],
    },
  },
  async run(args, ctx) {
    const parsed = parseArgs(summaryArgs, args);
    if (parsed.category !== undefined && !isCategory(parsed.category)) {
      throw new ToolInputError(`Kategori tidak dikenal. Pilihan: ${CATEGORIES.join(', ')}`);
    }
    const range = resolveRange(parsed, ctx.now);
    const rows = await ctx.repo.listBetween(
      ctx.userId,
      range.from,
      range.to,
      parsed.category ? { category: parsed.category } : {},
    );
    const summary = summarize(rows);
    return {
      from: range.from,
      to: range.to,
      total_idr: summary.totalIdr,
      transaction_count: summary.count,
      truncated: rows.length >= MAX_ROWS,
      by_category: summary.byCategory.map((c) => ({
        category: c.category,
        total_idr: c.totalIdr,
        count: c.count,
      })),
    };
  },
};

// ---------------------------------------------------------------------------
// list_recent_expenses
// ---------------------------------------------------------------------------

const recentArgs = z.object({
  limit: z.number().int().min(1).max(20).optional(),
});

const listRecentTool: Tool = {
  declaration: {
    name: 'list_recent_expenses',
    description: 'Daftar pengeluaran terakhir user (terbaru dulu). Pakai untuk "tadi gw catat apa aja?".',
    parameters: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 20, description: 'Jumlah entri, default 10.' },
      },
    },
  },
  async run(args, ctx) {
    const { limit = 10 } = parseArgs(recentArgs, args ?? {});
    const rows = await ctx.repo.listRecent(ctx.userId, limit);
    return {
      items: rows.map((r) => ({
        description: r.description,
        amount_idr: r.amountIdr,
        category: r.category,
        spent_on: r.spentOn,
      })),
    };
  },
};

export function createTools(): Tool[] {
  return [recordExpensesTool, getSpendingSummaryTool, listRecentTool];
}
