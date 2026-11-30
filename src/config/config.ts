import type { BlockFollowerConfig } from '#src/app/block-follower.js';
import type { CreationTrackerConfig } from '#src/app/creation-tracker.js';
import type { TrackerSettingsValues } from '#src/app/tracker-settings.js';
import type { TelegramConfig } from '#src/infra/telegram/telegram-adapter.js';
import readEnvOrThrow, { readEnv } from '#src/utils/env.js';

const isProduction = readEnv('NODE_ENV', 'development') === 'production';
const explorerUrl = readEnv('EXPLORER_URL', 'https://bscscan.com').replace(/\/+$/, '');
/** Largest range of one rescan, blocks. */
const maxRescanBlocks = 50_000;

/**
 * Reads the chat IDs of `TG_CHAT_IDS`: numbers with commas or spaces between them.
 * @throws if a value is not an integer
 */
const readChatIds = (): number[] =>
  readEnv('TG_CHAT_IDS', '')
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((value) => {
      const chatId = Number(value);
      if (!Number.isInteger(chatId)) throw new Error(`Invalid chat ID in TG_CHAT_IDS: ${value}`);
      return chatId;
    });

/** `auto` — use the trace API if the node has it; `on` — require it; `off` — never use it */
const readTraceMode = (): 'auto' | 'on' | 'off' => {
  const value = readEnv('TRACE', 'auto').toLowerCase();
  if (value !== 'auto' && value !== 'on' && value !== 'off') {
    throw new Error(`TRACE must be auto, on or off, not: ${value}`);
  }
  return value;
};

export const config = {
  logger: {
    level: readEnv('LOG_LEVEL', 'info'),
    pretty: !isProduction,
  },

  network: {
    rpcUrl: readEnvOrThrow('RPC_URL'),
    trace: readTraceMode(),
  },

  db: {
    path: readEnv('DB_PATH', 'data/tracker.db'),
    // contracts without an alert, a reference mark or a watched party are deleted after this time
    retentionDays: 14,
    pruneIntervalMs: 6 * 60 * 60 * 1000,
  },

  telegram: {
    token: readEnvOrThrow('TG_BOT_TOKEN'),
    chatIds: readChatIds(),
    explorerUrl,
    maxRescanBlocks,
    questionTtlMs: 10 * 60 * 1000,
  } satisfies TelegramConfig,

  // values of the first start; after it the database holds what the operator set in Telegram
  settingsDefaults: {
    mode: 'watchlist',
    threshold: 80,
  } satisfies TrackerSettingsValues,

  tracker: {
    maxMatches: 3,
    // unrelated contracts share up to ~15% of their opcode shingles; forks share 70% and more
    minMatchScore: 0.2,
    // a code of ~100 opcodes or less matches many unrelated small contracts
    minShingles: 100,
  } satisfies CreationTrackerConfig,

  follower: {
    pollIntervalMs: 1000,
    confirmations: 0,
    maxCatchUpBlocks: 20_000, // ~2.5 hours of BSC blocks
    scanConcurrency: 4,
    failuresBeforeAlert: 8,
    maxRetryDelayMs: 15_000,
    maxRescanBlocks,
  } satisfies BlockFollowerConfig,
} as const;
