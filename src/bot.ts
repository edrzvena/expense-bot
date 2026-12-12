import { Bot, InlineKeyboard, type Context } from 'grammy';
import type { Logger } from './logger.js';
import type { RateLimiter } from './ratelimit.js';
import type { ExpenseService } from './service.js';

export const HELP_TEXT = `Aku bot pencatat pengeluaran.

Catat, tulis aja:
• kopi 18rb
• gojek 23k, makan siang 35 ribu
• kemarin beli pulsa 50rb

Tanya:
• bulan ini habis berapa buat makan?
• tadi aku catat apa aja?

Perintah:
/rekap: ringkasan hari ini, minggu ini, bulan ini
/hapus: batalin entri terakhir
/help: bantuan ini

Pesanmu diproses lewat layanan AI pihak ketiga, jadi jangan kirim data sensitif (nomor kartu, password, dll).`;

export interface BotDeps {
  token: string;
  service: ExpenseService;
  limiter: RateLimiter;
  allowedUserIds: ReadonlySet<number>;
  logger: Logger;
}

/** The middleware below already rejects updates without a sender; this narrows the type. */
function requireUserId(ctx: Context): number {
  if (!ctx.from) throw new Error('Updates without a sender should have been rejected by middleware.');
  return ctx.from.id;
}

export function createBot(deps: BotDeps): Bot {
  const { service, limiter, allowedUserIds, logger } = deps;
  const bot = new Bot(deps.token);

  // Private chats only: financial data must never show up in a group.
  bot.use(async (ctx, next) => {
    if (ctx.chat?.type !== 'private' || !ctx.from) return;
    if (allowedUserIds.size > 0 && !allowedUserIds.has(ctx.from.id)) {
      await ctx.reply('Maaf, bot ini bersifat pribadi.');
      return;
    }
    await next();
  });

  bot.use(async (ctx, next) => {
    if (ctx.from && !limiter.allow(ctx.from.id)) {
      if (ctx.callbackQuery) await ctx.answerCallbackQuery({ text: 'Pelan-pelan ya.' });
      else await ctx.reply('Terlalu banyak pesan. Tunggu semenit lalu coba lagi.');
      return;
    }
    await next();
  });

  bot.command(['start', 'help'], (ctx) => ctx.reply(HELP_TEXT));

  bot.command('rekap', async (ctx) => {
    await ctx.replyWithChatAction('typing');
    await ctx.reply(await service.recap(requireUserId(ctx)));
  });

  bot.command('hapus', async (ctx) => {
    await ctx.reply(await service.deleteLast(requireUserId(ctx)));
  });

  bot.callbackQuery(/^(confirm|cancel):([0-9a-f]+)$/, async (ctx) => {
    const [, action, id = ''] = ctx.match;
    const text =
      action === 'confirm' ? await service.confirm(ctx.from.id, id) : service.cancel(ctx.from.id, id);
    await ctx.answerCallbackQuery();
    // Editing the message without reply_markup also removes the buttons.
    await ctx.editMessageText(text);
  });

  bot.on('message:text', async (ctx) => {
    const text = ctx.message.text;
    if (text.startsWith('/')) {
      await ctx.reply('Perintah itu nggak ada. Coba /help.');
      return;
    }

    await ctx.replyWithChatAction('typing');
    const reply = await service.handleText(ctx.from.id, text);

    if (reply.confirmId) {
      const keyboard = new InlineKeyboard()
        .text('✅ Simpan', `confirm:${reply.confirmId}`)
        .text('❌ Batal', `cancel:${reply.confirmId}`);
      await ctx.reply(reply.text, { reply_markup: keyboard });
    } else {
      await ctx.reply(reply.text);
    }
  });

  bot.catch((err) => {
    logger.error('unhandled bot error', { error: err.error instanceof Error ? err.error.message : String(err.error) });
  });

  return bot;
}
