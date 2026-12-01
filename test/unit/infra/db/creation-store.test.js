import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createCreationStore } from '#src/infra/db/creation-store.js';
import { initDB } from '#src/infra/db/db.js';
import { CONTRACT_A, CONTRACT_B } from '#test/_support/fixtures/addresses.js';
import { mockLogger } from '#test/_support/mocks/logger.js';

/**
 * @import { StorageSlot } from '#src/app/domain/types.ts'
 */

const createStore = () => createCreationStore(initDB({ path: ':memory:' }, mockLogger));

/** @type {StorageSlot[]} */
const STORAGE = [{ slot: `0x${'0'.repeat(64)}`, value: `0x${'0'.repeat(63)}1` }];

describe('createCreationStore', () => {
  it('returns undefined for an address without a record', () => {
    assert.equal(createStore().get(CONTRACT_A), undefined);
  });

  it('returns the init code without the state of the transaction after insert', () => {
    const store = createStore();

    store.insert(CONTRACT_A, '0x6080aabb');

    assert.deepEqual(store.get(CONTRACT_A), {
      initCode: '0x6080aabb',
      txInput: null,
      storage: null,
    });
  });

  it('returns the transaction input and the storage that were saved', () => {
    const store = createStore();
    store.insert(CONTRACT_A, '0x6080');

    store.saveState(CONTRACT_A, { txInput: '0xdeadbeef', storage: STORAGE });

    assert.deepEqual(store.get(CONTRACT_A), {
      initCode: '0x6080',
      txInput: '0xdeadbeef',
      storage: STORAGE,
    });
  });

  it('keeps an empty storage apart from a storage that was not read', () => {
    const store = createStore();
    store.insert(CONTRACT_A, '0x6080');
    store.insert(CONTRACT_B, '0x6080');

    store.saveState(CONTRACT_A, { txInput: '0x', storage: [] });
    store.saveState(CONTRACT_B, { txInput: null, storage: null });

    assert.deepEqual(store.get(CONTRACT_A), { initCode: '0x6080', txInput: '0x', storage: [] });
    assert.deepEqual(store.get(CONTRACT_B), { initCode: '0x6080', txInput: null, storage: null });
  });

  it('does not change the record of an address that is inserted again', () => {
    const store = createStore();
    store.insert(CONTRACT_A, '0x6080');
    store.saveState(CONTRACT_A, { txInput: '0xdeadbeef', storage: STORAGE });

    store.insert(CONTRACT_A, '0x6090');

    assert.equal(store.get(CONTRACT_A)?.initCode, '0x6080');
    assert.equal(store.get(CONTRACT_A)?.txInput, '0xdeadbeef');
  });
});
