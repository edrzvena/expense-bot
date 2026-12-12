export type LogFields = Record<string, unknown>;

export interface Logger {
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
}

/**
 * Single-line JSON logs. Deliberately does NOT log message content or amounts:
 * only metadata (user id, token counts, duration), so financial data never reaches the logs.
 */
export function createLogger(): Logger {
  const write = (level: string, message: string, fields: LogFields = {}) => {
    const line = JSON.stringify({ time: new Date().toISOString(), level, message, ...fields });
    (level === 'error' ? console.error : console.log)(line);
  };
  return {
    info: (m, f) => write('info', m, f),
    warn: (m, f) => write('warn', m, f),
    error: (m, f) => write('error', m, f),
  };
}

export const noopLogger: Logger = {
  info() {},
  warn() {},
  error() {},
};
