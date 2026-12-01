import type { BlockFollowerConfig } from '#src/app/block-follower.js';
import type { CreationTrackerConfig } from '#src/app/creation-tracker.js';
import type { ContractExplorerConfig } from '#src/app/contract-explorer.js';
import type { TrackerSettingsValues } from '#src/app/tracker-settings.js';
import type { TelegramConfig } from '#src/infra/telegram/telegram-adapter.js';
import type { WebConfig } from '#src/infra/web/web-adapter.js';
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

/**
 * Reads the port of the contract pages from `WEB_PORT`.
 * @throws if the value is not a port number
 */
const readWebPort = (): number => {
  const value = readEnv('WEB_PORT', '9999');
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`WEB_PORT must be a port number, not: ${value}`);
  }
  return port;
};

const webPort = readWebPort();
/** Base address of the page links in the Telegram messages. */
const webUrl = readEnv('WEB_PUBLIC_URL', `http://127.0.0.1:${webPort}`).replace(/\/+$/, '');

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
    webUrl,
    maxRescanBlocks,
    questionTtlMs: 10 * 60 * 1000,
  } satisfies TelegramConfig,

  // the contract pages are read-only and have no login
  web: {
    host: readEnv('WEB_HOST', '0.0.0.0'),
    port: webPort,
    explorerUrl,
    pageSize: 50,
  } satisfies WebConfig,

  analysis: {
    // longest time of one decompilation or of one line comparison
    timeoutMs: 20_000,
  },

  explorer: {
    // creation slots on a contract page; on a node without a storage dump each one is a request
    maxStorageSlots: 256,
    // slots that one click of "Load current storage" reads from the node
    storagePageSize: 1000,
    diffContext: 3,
  } satisfies ContractExplorerConfig,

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
