import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { CreationRecorder } from '#src/app/creation-recorder.js';
import { createCreationStore } from '#src/infra/db/creation-store.js';
import { initDB } from '#src/infra/db/db.js';
import TypedEmitter from '#src/utils/typed-emitter.js';
import { createTestContract, createTestCreation } from '#test/_support/factories/creation.js';
import {
  CONTRACT_A,
  CONTRACT_B,
  OTHER_TX_HASH,
  TX_HASH,
} from '#test/_support/fixtures/addresses.js';
import { mockLogger } from '#test/_support/mocks/logger.js';

/**
 * @import { ContractReport, CreationTrackerEvents } from '#src/app/creation-tracker.js'
 * @import { Address, Contract, Hex } from '#src/app/domain/types.ts'
 * @import { CreationState } from '#src/app/types/core.ts'
 */

/** @type {CreationState} */
const STATE = {
  txInput: '0xdeadbeef',
  storage: [{ slot: `0x${'0'.repeat(64)}`, value: `0x${'0'.repeat(63)}1` }],
};

/**
 * Source of the tracker event.
 * @extends {TypedEmitter<CreationTrackerEvents>}
 */
class TestTracker extends TypedEmitter {
  /** @param {CreationTrackerEvents['ContractDetected']} args */
  detect(...args) {
    this.emit('ContractDetected', ...args);
  }
}

/**
 * @param {Partial<Contract>} [overrides]
 * @returns {ContractReport}
 */
const createReport = (overrides = {}) => ({
  contract: createTestContract({ reason: 'watched', ...overrides }),
  watch: null,
  matches: [],
  cloneCount: 0,
  deployer: { count: 0, lastBlockTime: 0 },
  selectorCount: 0,
});

/**
 * Builds a started recorder on a real store in memory.
 * @param {(txHash: Hex, address: Address) => Promise<CreationState>} [readCreationState]
 */
const createRecorder = (readCreationState = async () => STATE) => {
  const tracker = new TestTracker();
  const store = createCreationStore(initDB({ path: ':memory:' }, mockLogger));
  /** @type {{txHash: Hex, address: Address}[]} */
  const reads = [];
  const recorder = new CreationRecorder({
    tracker,
    store,
    readCreationState: (txHash, address) => {
      reads.push({ txHash, address });
      return readCreationState(txHash, address);
    },
  });
  recorder.start();
  return { recorder, tracker, store, reads };
};

describe('CreationRecorder', () => {
  it('saves the init code of a detected contract before the node answers', () => {
    const { tracker, store } = createRecorder(() => new Promise(() => {}));

    tracker.detect(createReport(), createTestCreation({ initCode: '0x6080aa' }));

    assert.deepEqual(store.get(CONTRACT_A), { initCode: '0x6080aa', txInput: null, storage: null });
  });

  it('saves what the node gives about the creation transaction', async () => {
    const { recorder, tracker, store, reads } = createRecorder();

    tracker.detect(createReport(), createTestCreation({ initCode: '0x6080aa' }));
    await recorder.whenIdle();

    assert.deepEqual(reads, [{ txHash: TX_HASH, address: CONTRACT_A }]);
    assert.deepEqual(store.get(CONTRACT_A), { initCode: '0x6080aa', ...STATE });
  });

  it('reads the transactions one after another in the order of the detection', async () => {
    /** @type {string[]} */
    const events = [];
    const { recorder, tracker } = createRecorder(async (_txHash, address) => {
      events.push(`start ${address}`);
      await setImmediate();
      events.push(`end ${address}`);
      return STATE;
    });

    tracker.detect(createReport(), createTestCreation());
    tracker.detect(
      createReport({ address: CONTRACT_B, txHash: OTHER_TX_HASH }),
      createTestCreation({ address: CONTRACT_B, txHash: OTHER_TX_HASH }),
    );
    await recorder.whenIdle();

    assert.deepEqual(events, [
      `start ${CONTRACT_A}`,
      `end ${CONTRACT_A}`,
      `start ${CONTRACT_B}`,
      `end ${CONTRACT_B}`,
    ]);
  });

  it('does not save what the node answers after stop: the database can be closed then', async () => {
    /** @type {PromiseWithResolvers<CreationState>} */
    const answer = Promise.withResolvers();
    const { recorder, tracker, store } = createRecorder(() => answer.promise);
    tracker.detect(createReport(), createTestCreation({ initCode: '0x6080aa' }));
    // the read of the node starts in the next turn of the event loop
    await setImmediate();

    recorder.stop();
    answer.resolve(STATE);
    await recorder.whenIdle();

    assert.deepEqual(store.get(CONTRACT_A), { initCode: '0x6080aa', txInput: null, storage: null });
  });

  it('does not record a contract that is detected after stop', async () => {
    const { recorder, tracker, store } = createRecorder();

    recorder.stop();
    tracker.detect(createReport(), createTestCreation());
    await recorder.whenIdle();

    assert.equal(store.get(CONTRACT_A), undefined);
  });
});
