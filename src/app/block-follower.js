import { setTimeout as sleep } from 'node:timers/promises';
import TypedEmitter from '#src/utils/typed-emitter.js';

/**
 * @import { BlockCreations } from '#src/app/domain/types.ts'
 * @import { GetHeadBlock, KeyValueStore, ScanBlock, ScanScope } from '#src/app/types/core.ts'
 * @import { Logger } from '#src/utils/logger.ts'
 */

/**
 * @typedef {Object} BlockFollowerConfig
 * @property {number} pollIntervalMs      pause between two readings of the head
 * @property {number} confirmations       blocks that the follower stays behind the head
 * @property {number} maxCatchUpBlocks    largest gap that the follower scans after a stop; older blocks are skipped
 * @property {number} scanConcurrency     blocks scanned at the same time
 * @property {number} failuresBeforeAlert consecutive failures that give `ScanFailing`
 * @property {number} maxRetryDelayMs     longest pause after a failure
 * @property {number} maxRescanBlocks     largest range of one `rescan`
 */

/**
 * @typedef {Object} BlockFollowerStatus
 * @property {number | undefined} head       last head that the node returned
 * @property {number | undefined} cursor     last scanned block
 * @property {number} failures               consecutive failures
 * @property {string | undefined} lastError  message of the last failure, undefined after a success
 * @property {number | undefined} lastScanAt time of the last successful step, ms
 * @property {number} partialBlocks          blocks since the start that the node could not trace
 * @property {boolean} rescanning
 */

/**
 * @typedef {Object} BlockFollowerEvents
 * @property {[failure: {failures: number, error: string}]} ScanFailing
 * @property {[]} ScanRecovered
 * @property {[range: {from: number, to: number}]} BlocksSkipped
 */

const CURSOR_KEY = 'block-cursor';
const RESCAN_ATTEMPTS = 3;

/**
 * @param {number} from
 * @param {number} to inclusive
 * @returns {number[]}
 */
const createRange = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

/**
 * Follows the chain head: scans each block one time in the order of the block numbers and
 * gives the creations to `handleBlock`. The store keeps the number of the last scanned block,
 * so the follower continues from it after a restart.
 *
 * A failure of the node is expected: the follower waits and scans the same block again.
 * An error of `handleBlock` is not expected and rejects the loop.
 *
 * @extends {TypedEmitter<BlockFollowerEvents>}
 */
export class BlockFollower extends TypedEmitter {
  #getHeadBlock;
  #scanBlock;
  #handleBlock;
  #getScope;
  #store;
  #config;
  #logger;
  /** @type {number | undefined} */
  #cursor;
  /** @type {number | undefined} */
  #head;
  #failures = 0;
  /** @type {string | undefined} */
  #lastError;
  /** @type {number | undefined} */
  #lastScanAt;
  #partialBlocks = 0;
  #rescanning = false;
  /** @type {AbortController | null} */
  #abort = null;
  /** @type {Promise<void> | null} */
  #loop = null;

  /**
   * @param {Object} param
   * @param {GetHeadBlock} param.getHeadBlock
   * @param {ScanBlock} param.scanBlock
   * @param {(scan: BlockCreations) => number} param.handleBlock returns the number of alerts
   * @param {() => ScanScope | null} param.getScope null if there is nothing to scan for
   * @param {KeyValueStore} param.store
   * @param {BlockFollowerConfig} param.config
   * @param {Logger} param.logger
   */
  constructor({ getHeadBlock, scanBlock, handleBlock, getScope, store, config, logger }) {
    super();
    this.#getHeadBlock = getHeadBlock;
    this.#scanBlock = scanBlock;
    this.#handleBlock = handleBlock;
    this.#getScope = getScope;
    this.#store = store;
    this.#config = config;
    this.#logger = logger;
    const saved = store.get(CURSOR_KEY);
    this.#cursor = saved === undefined ? undefined : Number(saved);
  }

  /**
   * Starts the loop. The returned promise settles when the loop ends: it rejects on an
   * unexpected error.
   * @returns {Promise<void>}
   */
  start() {
    if (this.#loop) return this.#loop;
    this.#abort = new AbortController();
    this.#loop = this.#run(this.#abort.signal);
    return this.#loop;
  }

  /** Stops the loop after the current step. */
  async stop() {
    this.#abort?.abort();
    await this.#loop?.catch(() => {});
    this.#loop = null;
  }

  /** @returns {BlockFollowerStatus} */
  getStatus() {
    return {
      head: this.#head,
      cursor: this.#cursor,
      failures: this.#failures,
      lastError: this.#lastError,
      lastScanAt: this.#lastScanAt,
      partialBlocks: this.#partialBlocks,
      rescanning: this.#rescanning,
    };
  }

  /**
   * Scans the last `blockCount` blocks before the cursor again. A block that fails
   * `RESCAN_ATTEMPTS` times is skipped and counted.
   * @param {number} blockCount
   * @returns {Promise<{ok: true, blocks: number, failedBlocks: number, partialBlocks: number, detected: number} | {ok: false, reason: string}>}
   *   `partialBlocks` are the blocks that the node could not trace
   */
  async rescan(blockCount) {
    const { maxRescanBlocks, scanConcurrency } = this.#config;
    if (this.#rescanning) return { ok: false, reason: 'a rescan is already in progress' };
    if (this.#cursor === undefined) return { ok: false, reason: 'no block is scanned yet' };
    if (!Number.isInteger(blockCount) || blockCount < 1 || blockCount > maxRescanBlocks) {
      return { ok: false, reason: `block count must be from 1 to ${maxRescanBlocks}` };
    }
    const scope = this.#getScope();
    if (!scope) return { ok: false, reason: 'the watchlist is empty' };

    this.#rescanning = true;
    const to = this.#cursor;
    const from = Math.max(to - blockCount + 1, 0);
    let failedBlocks = 0;
    let partialBlocks = 0;
    let detected = 0;
    try {
      for (let start = from; start <= to; start += scanConcurrency) {
        const numbers = createRange(start, Math.min(to, start + scanConcurrency - 1));
        const scans = await Promise.all(numbers.map((it) => this.#scanWithRetry(it, scope)));
        for (const scan of scans) {
          if (!scan) {
            failedBlocks++;
            continue;
          }
          if (scan.isPartial) partialBlocks++;
          detected += this.#handleBlock(scan);
        }
      }
    } finally {
      this.#rescanning = false;
    }
    this.#logger.info({ from, to, failedBlocks, partialBlocks, detected }, 'Rescan completed');
    return { ok: true, blocks: to - from + 1, failedBlocks, partialBlocks, detected };
  }

  /**
   * @param {number} blockNumber
   * @param {ScanScope} scope
   * @returns {Promise<BlockCreations | null>} null after `RESCAN_ATTEMPTS` failures
   */
  async #scanWithRetry(blockNumber, scope) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.#scanBlock(blockNumber, scope);
      } catch (err) {
        if (attempt < RESCAN_ATTEMPTS) continue;
        this.#logger.warn({ err, blockNumber }, 'Rescan of block failed');
        return null;
      }
    }
  }

  /** @param {AbortSignal} signal */
  async #run(signal) {
    while (!signal.aborted) {
      /** @type {BlockCreations[]} */
      let scans = [];
      let last = this.#cursor;
      try {
        ({ scans, last } = await this.#scanNext());
        this.#handleSuccess();
      } catch (err) {
        this.#handleFailure(err);
      }

      // outside of the try: an error of the handler is a defect, not a node failure
      for (const scan of scans) this.#handleBlock(scan);
      const partial = scans.filter((it) => it.isPartial).map((it) => it.blockNumber);
      if (partial.length > 0) {
        this.#partialBlocks += partial.length;
        this.#logger.warn(
          { blocks: partial },
          'Node could not trace blocks, inner creations missed',
        );
      }
      if (last !== undefined && last !== this.#cursor) {
        this.#cursor = last;
        this.#store.set(CURSOR_KEY, String(last));
      }

      const isBehind =
        this.#failures === 0 && last !== undefined && this.#head !== undefined && last < this.#head;
      if (!isBehind) await sleep(this.#getPauseMs(), undefined, { signal }).catch(() => {});
    }
  }

  /**
   * Reads the head and scans the next blocks after the cursor, at most `scanConcurrency`.
   * @returns {Promise<{scans: BlockCreations[], last: number}>} `last` is the new cursor
   */
  async #scanNext() {
    const { confirmations, maxCatchUpBlocks, scanConcurrency } = this.#config;
    const head = (await this.#getHeadBlock()) - confirmations;
    this.#head = head;

    // the first start has no cursor: the follower starts from the head block
    let cursor = this.#cursor ?? head - 1;
    if (head - cursor > maxCatchUpBlocks) {
      const range = { from: cursor + 1, to: head - maxCatchUpBlocks };
      this.#logger.warn(range, 'Gap is too large, blocks skipped');
      this.emit('BlocksSkipped', range);
      cursor = range.to;
    }
    if (cursor >= head) return { scans: [], last: cursor };

    const last = Math.min(head, cursor + scanConcurrency);
    const scope = this.#getScope();
    if (!scope) return { scans: [], last: head };
    const scans = await Promise.all(
      createRange(cursor + 1, last).map((it) => this.#scanBlock(it, scope)),
    );
    return { scans, last };
  }

  #handleSuccess() {
    this.#lastScanAt = Date.now();
    this.#lastError = undefined;
    if (this.#failures >= this.#config.failuresBeforeAlert) {
      this.#logger.info('Block scan recovered');
      this.emit('ScanRecovered');
    }
    this.#failures = 0;
  }

  /** @param {any} err */
  #handleFailure(err) {
    this.#failures++;
    this.#lastError = String(err?.shortMessage ?? err?.message ?? err);
    this.#logger.warn({ err, failures: this.#failures, cursor: this.#cursor }, 'Block scan failed');
    if (this.#failures === this.#config.failuresBeforeAlert) {
      this.emit('ScanFailing', { failures: this.#failures, error: this.#lastError });
    }
  }

  /** The pause doubles with each consecutive failure up to `maxRetryDelayMs`. */
  #getPauseMs() {
    const { pollIntervalMs, maxRetryDelayMs } = this.#config;
    if (this.#failures === 0) return pollIntervalMs;
    return Math.min(pollIntervalMs * 2 ** Math.min(this.#failures, 10), maxRetryDelayMs);
  }
}
