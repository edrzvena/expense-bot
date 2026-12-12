import 'dotenv/config';
import { createBot } from './bot.js';
import { ConfigError, loadConfig } from './config.js';
import { SheetsExpenseRepo } from './db/sheets.js';
import { createLlmClient } from './llm/factory.js';
import { createLogger } from './logger.js';
import { PendingStore } from './pending.js';
import { RateLimiter } from './ratelimit.js';
import { ExpenseService } from './service.js';

async function main(): Promise<void> {
  const logger = createLogger();

  let config;
  try {
    config = loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(error.message);
      process.exit(1);
    }
    throw error;
  }

  const service = new ExpenseService({
    llm: createLlmClient(config.llm),
    repo: new SheetsExpenseRepo({ url: config.sheetsWebappUrl, secret: config.sheetsSecret }),
    pending: new PendingStore(),
    confirmAboveIdr: config.confirmAboveIdr,
    logger,
  });

  const bot = createBot({
    token: config.telegramToken,
    service,
    limiter: new RateLimiter(config.rateLimitPerMinute),
    allowedUserIds: config.allowedUserIds,
    logger,
  });

  const shutdown = (signal: string) => {
    logger.info('shutting down', { signal });
    void bot.stop();
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));

  await bot.start({
    onStart: (me) => logger.info('bot started', { username: me.username, provider: config.llm.provider, model: config.llm.model }),
  });
}

main().catch((error) => {
  console.error('fatal:', error instanceof Error ? error.message : error);
  process.exit(1);
});
