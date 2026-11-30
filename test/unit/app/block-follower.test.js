import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { BlockFollower } from '#src/app/block-follower.js';
import { createTestScan } from '#test/_support/factories/creation.js';
import { mockLogger } from '#test/_support/mocks/logger.js';

/**
 * @import { BlockFollowerConfig } from '#src/app/block-follower.js'
 * @import { BlockCreations } from '#src/app/domain/types.ts'
 * @import { ScanScope } from '#src/app/types/core.ts'
 */

/** @type {BlockFollowerConfig} */
const CONFIG = {
  pollIntervalMs: 5,
  confirmations: 0,
  maxCatchUpBlocks: 100,
  scanConcurrency: 2,
  failuresBeforeAlert: 2,
  maxRetryDelayMs: 10,
  maxRescanBlocks: 50,
};

/** @type {ScanScope} */
const ALL = { kind: 'all' };

/** @type {BlockFollower[]} */
const followers = [];

/**
 * @param {Object} [param]
 * @param {number} [param.head]
 * @param {string} [param.cursor] saved cursor
 * @param {(blockNumber: number) => Promise<BlockCreations>} [param.scanBlock]
 * @param {(scan: BlockCreations) => number} [param.handleBlock]
 * @param {() => ScanScope | null} [param.getScope]
 * @param {Partial<BlockFollowerConfig>} [param.config]
 */
const createFollower = ({
  head = 100,
  cursor,
  scanBlock = async (blockNumber) => createTestScan([], { blockNumber }),
  handleBlock = () => 0,
  getScope = () => ALL,
  config = {},
} = {}) => {
  /** @type {Map<string, string>} */
  const values = new Map(cursor === undefined ? [] : [['block-cursor', cursor]]);
  const state = { head };
  /** @type {number[]} */
  const handled = [];
  const scan = mock.fn(scanBlock);
  const follower = new BlockFollower({
    getHeadBlock: async () => state.head,
    scanBlock: scan,
    handleBlock: (result) => {
      handled.push(result.blockNumber);
      return handleBlock(result);
    },
    getScope,
    store: { get: (key) => values.get(key), set: (key, value) => void values.set(key, value) },
    config: { ...CONFIG, ...config },
    logger: mockLogger,
  });
  followers.push(follower);
  return { follower, state, handled, scan, values };
};

/**
 * Waits until the condition is true. The follower uses real timers of a few milliseconds.
 * @param {() => boolean} condition
 */
const waitFor = async (condition) => {
  const deadline = Date.now() + 2000;
  while (!condition() && Date.now() < deadline) await flush();
  assert.ok(condition(), 'condition was not met');
};

describe('BlockFollower', () => {
  afterEach(async () => {
    await Promise.all(followers.splice(0).map((it) => it.stop()));
  });

  it('starts from the head block on the first start', async () => {
    const { follower, handled, values } = createFollower({ head: 100 });

    follower.start();
    await waitFor(() => handled.length === 1);

    assert.deepEqual(handled, [100]);
    assert.equal(values.get('block-cursor'), '100');
  });

  it('continues after the saved cursor', async () => {
    const { follower, handled } = createFollower({ head: 100, cursor: '97' });

    follower.start();
    await waitFor(() => handled.length === 3);

    assert.deepEqual(handled, [98, 99, 100]);
  });

  it('scans a new block after the head moves', async () => {
    const { follower, handled, state } = createFollower({ head: 100 });
    follower.start();
    await waitFor(() => handled.length === 1);

    state.head = 101;
    await waitFor(() => handled.length === 2);

    assert.deepEqual(handled, [100, 101]);
  });

  it('gives the blocks to the handler in the order of their numbers', async () => {
    const { follower, handled } = createFollower({
      head: 100,
      cursor: '96',
      // an older block answers later than a newer one
      scanBlock: async (blockNumber) => {
        for (let i = 0; i < (100 - blockNumber) * 3; i++) await flush();
        return createTestScan([], { blockNumber });
      },
    });

    follower.start();
    await waitFor(() => handled.length === 4);

    assert.deepEqual(handled, [97, 98, 99, 100]);
  });

  it('stays behind the head by the confirmations', async () => {
    const { follower, handled } = createFollower({
      head: 100,
      cursor: '95',
      config: { confirmations: 3 },
    });

    follower.start();
    await waitFor(() => handled.length === 2);
    await flush();

    assert.deepEqual(handled, [96, 97]);
  });

  it('skips the blocks of a gap larger than maxCatchUpBlocks', async () => {
    const { follower, handled } = createFollower({
      head: 1000,
      cursor: '100',
      config: { maxCatchUpBlocks: 2 },
    });
    const skipped = mock.fn();
    follower.on('BlocksSkipped', skipped);

    follower.start();
    await waitFor(() => handled.length === 2);

    assert.deepEqual(handled, [999, 1000]);
    assert.deepEqual(skipped.mock.calls[0].arguments[0], { from: 101, to: 998 });
  });

  it('moves the cursor without a scan if there is no scope', async () => {
    const { follower, scan, values } = createFollower({ head: 100, getScope: () => null });

    follower.start();
    await waitFor(() => values.get('block-cursor') === '100');

    assert.equal(scan.mock.callCount(), 0);
  });

  it('scans the same block again after a node failure', async () => {
    let failuresLeft = 1;
    const { follower, handled, scan } = createFollower({
      head: 100,
      scanBlock: async (blockNumber) => {
        if (failuresLeft-- > 0) throw new Error('node is down');
        return createTestScan([], { blockNumber });
      },
    });

    follower.start();
    await waitFor(() => handled.length === 1);

    assert.deepEqual(handled, [100]);
    assert.equal(scan.mock.callCount(), 2);
    assert.equal(follower.getStatus().failures, 0);
  });

  it('emits ScanFailing one time and ScanRecovered after the node works again', async () => {
    let failuresLeft = 3;
    const { follower, handled } = createFollower({
      head: 100,
      scanBlock: async (blockNumber) => {
        if (failuresLeft-- > 0) throw new Error('node is down');
        return createTestScan([], { blockNumber });
      },
    });
    const failing = mock.fn();
    const recovered = mock.fn();
    follower.on('ScanFailing', failing);
    follower.on('ScanRecovered', recovered);

    follower.start();
    await waitFor(() => handled.length === 1);

    assert.equal(failing.mock.callCount(), 1);
    assert.deepEqual(failing.mock.calls[0].arguments[0], { failures: 2, error: 'node is down' });
    assert.equal(recovered.mock.callCount(), 1);
  });

  it('rejects the loop on an error of the handler', async () => {
    const { follower } = createFollower({
      handleBlock: () => {
        throw new Error('defect');
      },
    });

    await assert.rejects(follower.start(), /defect/);
  });

  it('reports its position', async () => {
    const { follower, handled } = createFollower({ head: 100 });
    follower.start();
    await waitFor(() => handled.length === 1);

    const status = follower.getStatus();

    assert.equal(status.head, 100);
    assert.equal(status.cursor, 100);
    assert.equal(status.lastError, undefined);
  });

  describe('rescan', () => {
    it('scans the last blocks before the cursor again', async () => {
      const { follower, handled } = createFollower({ cursor: '100', handleBlock: () => 1 });

      const result = await follower.rescan(3);

      assert.deepEqual(result, {
        ok: true,
        blocks: 3,
        failedBlocks: 0,
        partialBlocks: 0,
        detected: 3,
      });
      assert.deepEqual(handled, [98, 99, 100]);
    });

    it('counts a block that fails each attempt and scans the other blocks', async () => {
      const { follower, handled } = createFollower({
        cursor: '100',
        scanBlock: async (blockNumber) => {
          if (blockNumber === 99) throw new Error('no state');
          return createTestScan([], { blockNumber });
        },
      });

      const result = await follower.rescan(3);

      assert.deepEqual(result, {
        ok: true,
        blocks: 3,
        failedBlocks: 1,
        partialBlocks: 0,
        detected: 0,
      });
      assert.deepEqual(handled, [98, 100]);
    });

    it('counts the blocks that the node could not trace', async () => {
      const { follower } = createFollower({
        cursor: '100',
        scanBlock: async (blockNumber) =>
          createTestScan([], { blockNumber, isPartial: blockNumber < 100 }),
      });

      const result = await follower.rescan(3);

      assert.equal(result.ok && result.partialBlocks, 2);
    });

    it('rejects a block count outside of the limit', async () => {
      const { follower } = createFollower({ cursor: '100' });

      assert.equal((await follower.rescan(0)).ok, false);
      assert.equal((await follower.rescan(51)).ok, false);
    });

    it('rejects a rescan before the first scanned block', async () => {
      const { follower } = createFollower();

      assert.deepEqual(await follower.rescan(3), { ok: false, reason: 'no block is scanned yet' });
    });

    it('rejects a rescan without a scope', async () => {
      const { follower } = createFollower({ cursor: '100', getScope: () => null });

      assert.deepEqual(await follower.rescan(3), { ok: false, reason: 'the watchlist is empty' });
    });

    it('rejects a second rescan while the first one runs', async () => {
      const { follower } = createFollower({ cursor: '100' });

      const first = follower.rescan(3);
      const second = await follower.rescan(3);
      await first;

      assert.deepEqual(second, { ok: false, reason: 'a rescan is already in progress' });
    });
  });
});
