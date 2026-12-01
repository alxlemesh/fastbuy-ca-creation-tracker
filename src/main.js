import { BlockFollower } from './app/block-follower.js';
import { ContractExplorer } from './app/contract-explorer.js';
import { CreationRecorder } from './app/creation-recorder.js';
import { CreationTracker } from './app/creation-tracker.js';
import { TrackerSettings } from './app/tracker-settings.js';
import { config } from './config/config.ts';
import {
  AnalysisRunner,
  createDecompiler,
  makeDiffLines,
} from './infra/analysis/analysis-runner.js';
import {
  makeDumpStorage,
  makeReadCreationState,
  makeReadStorage,
} from './infra/blockchain/contract-state.js';
import { detectTraceSupport, makeScanBlock } from './infra/blockchain/creation-scan/scan-block.js';
import {
  createPublicClient,
  hashCode,
  makeGetHeadBlock,
  makeReadCode,
} from './infra/blockchain/public-client.js';
import { createContractStore } from './infra/db/contract-store.js';
import { createCreationStore } from './infra/db/creation-store.js';
import { initDB } from './infra/db/db.js';
import { createDecompilationStore } from './infra/db/decompilation-store.js';
import { createKeyValueStore } from './infra/db/key-value-store.js';
import { WatchlistStore } from './infra/db/watchlist-store.js';
import { createLogger } from './infra/logger/pino-logger.js';
import { TelegramAdapter } from './infra/telegram/telegram-adapter.js';
import { WebAdapter } from './infra/web/web-adapter.js';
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
const creationStore = createCreationStore(db);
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

const creationRecorder = new CreationRecorder({
  tracker,
  store: creationStore,
  readCreationState: makeReadCreationState({ client: publicClient, trace: trace.enabled, logger }),
});

const analysisRunner = new AnalysisRunner({ timeoutMs: config.analysis.timeoutMs, logger });

const contractExplorer = new ContractExplorer({
  store: contractStore,
  creationStore,
  decompilationStore: createDecompilationStore(db),
  decompiler: createDecompiler(analysisRunner),
  diffLines: makeDiffLines(analysisRunner),
  readStorage: makeReadStorage({ client: publicClient, logger }),
  dumpStorage: makeDumpStorage({ client: publicClient, logger }),
  hash: hashCode,
  config: config.explorer,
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

// ── Web ──

const webAdapter = new WebAdapter({ config: config.web, logger, explorer: contractExplorer });

// ── Lifecycle ──

lifecycle.register({ name: 'web', stop: () => webAdapter.stop() });
lifecycle.register({ name: 'blockFollower', stop: () => blockFollower.stop() });
lifecycle.register({ name: 'tracker', stop: () => tracker.stop() });
lifecycle.register({ name: 'creationRecorder', stop: () => creationRecorder.stop() });
lifecycle.register({ name: 'pruneTimer', stop: () => clearInterval(pruneTimer) });
lifecycle.register({ name: 'analysis', stop: () => analysisRunner.stop() });
lifecycle.register({ name: 'telegram', stop: () => telegramAdapter.stop() });
lifecycle.register({ name: 'db', stop: () => db.close() });
attachProcessShutdown({ logger, shutdown, telegramAdapter });

// ── Start ──

// a port that is not free stops the start before the bot reads its first update
await webAdapter.start();
await telegramAdapter.connect();
pruneContracts();
tracker.start();
creationRecorder.start();
telegramAdapter.start();
// the promise rejects on an unexpected error: the process must stop then
blockFollower.start();

logger.info(
  { settings: settings.values, watchlist: watchlist.size, web: config.telegram.webUrl },
  'App started successfully',
);
