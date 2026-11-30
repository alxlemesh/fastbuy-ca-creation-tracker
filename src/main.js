import { BlockFollower } from './app/block-follower.js';
import { CreationTracker } from './app/creation-tracker.js';
import { TrackerSettings } from './app/tracker-settings.js';
import { config } from './config/config.ts';
import { detectTraceSupport, makeScanBlock } from './infra/blockchain/creation-scan/scan-block.js';
import {
  createPublicClient,
  hashCode,
  makeGetHeadBlock,
  makeReadCode,
} from './infra/blockchain/public-client.js';
import { createContractStore } from './infra/db/contract-store.js';
import { initDB } from './infra/db/db.js';
import { createKeyValueStore } from './infra/db/key-value-store.js';
import { WatchlistStore } from './infra/db/watchlist-store.js';
import { createLogger } from './infra/logger/pino-logger.js';
import { TelegramAdapter } from './infra/telegram/telegram-adapter.js';
import { Lifecycle } from './lifecycle.js';
import { attachProcessShutdown, makeShutdown } from './process-shutdown.js';
/**
 * @import { ScanScope } from './app/types/core.ts'
 */

// ── Core ──

const logger = createLogger(config.logger);
const lifecycle = new Lifecycle(logger);
const shutdown = makeShutdown({ logger, lifecycle });

const db = initDB(config.db, logger);
const keyValueStore = createKeyValueStore(db);
const contractStore = createContractStore(db);
const watchlist = new WatchlistStore(db);
const settings = new TrackerSettings({ store: keyValueStore, defaults: config.settingsDefaults });

// ── Blockchain ──

const publicClient = createPublicClient(config.network.rpcUrl);

/**
 * Decides if the block scan uses the trace API of the node.
 * @returns {Promise<{enabled: boolean, reason: string}>}
 */
const resolveTrace = async () => {
  if (config.network.trace === 'off') return { enabled: false, reason: 'TRACE=off' };
  const support = await detectTraceSupport(publicClient);
  if (support.supported) return { enabled: true, reason: '' };
  if (config.network.trace === 'on') {
    throw new Error(`TRACE=on, but the node has no trace API: ${support.reason}`);
  }
  return { enabled: false, reason: 'the node has no debug_trace API' };
};

const trace = await resolveTrace();
logger.info({ trace, chainId: await publicClient.getChainId() }, 'Node connected');

// ── Application ──

const tracker = new CreationTracker({
  store: contractStore,
  watchlist,
  settings,
  readCode: makeReadCode(publicClient),
  hashCode,
  config: config.tracker,
  logger,
});

/** @returns {ScanScope | null} null: the watchlist is empty and the mode needs it */
const getScope = () => {
  if (settings.mode === 'all') return { kind: 'all' };
  return watchlist.size > 0 ? { kind: 'watched', isWatched: watchlist.has } : null;
};

const blockFollower = new BlockFollower({
  getHeadBlock: makeGetHeadBlock(publicClient),
  scanBlock: makeScanBlock({ client: publicClient, trace: trace.enabled }),
  handleBlock: tracker.handleBlock,
  getScope,
  store: keyValueStore,
  config: config.follower,
  logger,
});

const pruneContracts = () => {
  const cutoff = Math.floor(Date.now() / 1000) - config.db.retentionDays * 86_400;
  const deleted = contractStore.prune(cutoff);
  if (deleted > 0) logger.info({ deleted }, 'Old contracts deleted');
};
const pruneTimer = setInterval(pruneContracts, config.db.pruneIntervalMs);
pruneTimer.unref();

// ── Telegram ──

const telegramAdapter = new TelegramAdapter({
  config: config.telegram,
  logger,
  tracker,
  watchlist,
  settings,
  follower: blockFollower,
  contractStore,
  trace,
});

// ── Lifecycle ──

lifecycle.register({ name: 'blockFollower', stop: () => blockFollower.stop() });
lifecycle.register({ name: 'tracker', stop: () => tracker.stop() });
lifecycle.register({ name: 'pruneTimer', stop: () => clearInterval(pruneTimer) });
lifecycle.register({ name: 'telegram', stop: () => telegramAdapter.stop() });
lifecycle.register({ name: 'db', stop: () => db.close() });
attachProcessShutdown({ logger, shutdown, telegramAdapter });

// ── Start ──

await telegramAdapter.connect();
pruneContracts();
tracker.start();
telegramAdapter.start();
// the promise rejects on an unexpected error: the process must stop then
blockFollower.start();

logger.info({ settings: settings.values, watchlist: watchlist.size }, 'App started successfully');
