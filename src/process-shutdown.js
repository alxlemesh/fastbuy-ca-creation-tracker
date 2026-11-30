import { setTimeout as sleep } from 'node:timers/promises';

/**
 * @import { Logger } from './utils/logger.ts'
 * @import { Lifecycle } from './lifecycle.js'
 * @import { TelegramAdapter } from './infra/telegram/telegram-adapter.js'
 */

const SHUTDOWN_TIMEOUT_MS = 5000;
const NOTIFY_TIMEOUT_MS = 1000;

/**
 * Creates the graceful stop function: runs lifecycle.stop() with a fallback timeout for a
 * step that hangs, and always ends the process with process.exit().
 *
 * @param {Object} param
 * @param {Logger} param.logger
 * @param {Lifecycle} param.lifecycle
 * @returns {(reason: string, exitCode?: number) => Promise<void>}
 */
export const makeShutdown =
  ({ logger, lifecycle }) =>
  async (reason, exitCode = 0) => {
    const timer = setTimeout(() => {
      logger.fatal('Shutdown timeout exceeded, forcing exit');
      process.exit(exitCode);
    }, SHUTDOWN_TIMEOUT_MS).unref();
    try {
      await lifecycle.stop(reason);
    } finally {
      clearTimeout(timer);
      process.exit(exitCode);
    }
  };

/**
 * Connects shutdown to the process events: the signals (SIGINT/SIGTERM) and the fatal errors
 * (unhandledRejection/uncaughtException) start shutdown(); a fatal error also sends a
 * best-effort message to Telegram.
 *
 * @param {Object} param
 * @param {Logger} param.logger
 * @param {(reason: string, exitCode?: number) => Promise<void>} param.shutdown
 * @param {Pick<TelegramAdapter, 'sendMessageNow'>} param.telegramAdapter
 */
export const attachProcessShutdown = ({ logger, shutdown, telegramAdapter }) => {
  /**
   * Gives the message a chance to go, but does not block shutdown longer than NOTIFY_TIMEOUT_MS.
   * @param {string} message
   */
  const notify = (message) =>
    Promise.race([
      telegramAdapter.sendMessageNow(message).catch(() => {}),
      sleep(NOTIFY_TIMEOUT_MS),
    ]);

  process.on('unhandledRejection', async (reason, promise) => {
    logger.fatal({ reason, promise }, 'Unhandled Rejection');
    await notify('🔴 Tracker stops: Unhandled Rejection');
    shutdown('unhandledRejection', 1);
  });

  process.on('uncaughtException', async (err, origin) => {
    logger.fatal({ err, origin }, `Uncaught Exception (origin: ${origin})`);
    await notify(`🔴 Tracker stops: Uncaught Exception (origin: ${origin})`);
    shutdown('uncaughtException', 1);
  });

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
      logger.info(`Received ${signal}`);
      shutdown(signal);
    });
  }
};
