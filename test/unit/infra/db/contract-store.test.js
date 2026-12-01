import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { createContractStore } from '#src/infra/db/contract-store.js';
import { createCreationStore } from '#src/infra/db/creation-store.js';
import { initDB } from '#src/infra/db/db.js';
import { createDecompilationStore } from '#src/infra/db/decompilation-store.js';
import { WatchlistStore } from '#src/infra/db/watchlist-store.js';
import { createTestCode, hashTestCode } from '#test/_support/factories/bytecode.js';
import { createTestContract } from '#test/_support/factories/creation.js';
import {
  CONTRACT_A,
  CONTRACT_B,
  CONTRACT_C,
  DEPLOYER,
  OTHER_DEPLOYER,
} from '#test/_support/fixtures/addresses.js';
import { mockLogger } from '#test/_support/mocks/logger.js';

/**
 * @import { ContractStore, CreationStore, DecompilationStore } from '#src/app/types/core.ts'
 */

const CODE = createTestCode();

describe('createContractStore', () => {
  /** @type {ContractStore} */
  let store;
  /** @type {WatchlistStore} */
  let watchlist;
  /** @type {CreationStore} */
  let creationStore;
  /** @type {DecompilationStore} */
  let decompilationStore;

  beforeEach(() => {
    const db = initDB({ path: ':memory:' }, mockLogger);
    store = createContractStore(db);
    creationStore = createCreationStore(db);
    decompilationStore = createDecompilationStore(db);
    watchlist = new WatchlistStore(db);
  });

  describe('insert', () => {
    it('returns the contract that was inserted', () => {
      const contract = createTestContract({ reason: 'watched', matchScore: 0.5 });

      assert.equal(store.insert(contract, CODE), true);

      assert.deepEqual(store.get(CONTRACT_A), contract);
    });

    it('does not change a contract that is already recorded', () => {
      store.insert(createTestContract({ blockNumber: 1 }), null);

      const inserted = store.insert(createTestContract({ blockNumber: 2 }), null);

      assert.equal(inserted, false);
      assert.equal(store.get(CONTRACT_A)?.blockNumber, 1);
    });

    it('keeps the code only if it is given', () => {
      const withCode = createTestContract({ address: CONTRACT_A });
      const otherCode = createTestCode({ seed: 2 });
      const withoutCode = createTestContract({
        address: CONTRACT_B,
        codeHash: hashTestCode(otherCode),
      });

      store.insert(withCode, CODE);
      store.insert(withoutCode, null);

      assert.equal(store.readCode(withCode.codeHash), CODE);
      assert.equal(store.readCode(withoutCode.codeHash), undefined);
    });
  });

  it('returns undefined for an unknown contract', () => {
    assert.equal(store.get(CONTRACT_A), undefined);
  });

  it('saves a code after the insert', () => {
    const contract = createTestContract();
    store.insert(contract, null);

    store.saveCode(contract.codeHash, CODE);

    assert.equal(store.readCode(contract.codeHash), CODE);
  });

  describe('listReferences', () => {
    it('returns a kept contract with its code', () => {
      store.insert(createTestContract({ reason: 'watched' }), CODE);

      const references = store.listReferences();

      assert.equal(references.length, 1);
      assert.equal(references[0].contract.address, CONTRACT_A);
      assert.equal(references[0].code, CODE);
    });

    it('returns a contract with each reason', () => {
      store.insert(createTestContract({ address: CONTRACT_A, reason: 'watched' }), CODE);
      store.insert(createTestContract({ address: CONTRACT_B, reason: 'similar' }), CODE);
      store.insert(createTestContract({ address: CONTRACT_C, reason: 'manual' }), CODE);

      assert.equal(store.listReferences().length, 3);
    });

    it('does not return a contract without a reason', () => {
      watchlist.add({ address: DEPLOYER });
      store.insert(createTestContract(), CODE);

      assert.deepEqual(store.listReferences(), []);
    });

    it('does not return a contract without a kept code', () => {
      store.insert(createTestContract({ reason: 'watched' }), null);

      assert.deepEqual(store.listReferences(), []);
    });

    it('keeps returning the contracts of an address after its removal from the watchlist', () => {
      watchlist.add({ address: DEPLOYER });
      store.insert(createTestContract({ reason: 'watched' }), CODE);

      watchlist.remove(DEPLOYER);

      assert.equal(store.listReferences().length, 1);
    });
  });

  describe('listByParty', () => {
    it('returns the contracts of the address in any role, newest first', () => {
      store.insert(createTestContract({ address: CONTRACT_A, blockNumber: 1 }), null);
      store.insert(
        createTestContract({
          address: CONTRACT_B,
          blockNumber: 2,
          txFrom: OTHER_DEPLOYER,
          creator: OTHER_DEPLOYER,
        }),
        null,
      );
      store.insert(
        createTestContract({
          address: CONTRACT_C,
          blockNumber: 3,
          txFrom: OTHER_DEPLOYER,
          creator: DEPLOYER,
        }),
        null,
      );

      assert.deepEqual(
        store.listByParty(DEPLOYER).map((it) => it.address),
        [CONTRACT_C, CONTRACT_A],
      );
    });
  });

  describe('listRecent', () => {
    beforeEach(() => {
      store.insert(createTestContract({ address: CONTRACT_A, blockNumber: 1 }), null);
      store.insert(
        createTestContract({ address: CONTRACT_B, blockNumber: 2, reason: 'similar' }),
        null,
      );
      store.insert(
        createTestContract({ address: CONTRACT_C, blockNumber: 3, txFrom: OTHER_DEPLOYER }),
        null,
      );
    });

    it('returns the newest contracts up to the limit', () => {
      assert.deepEqual(
        store.listRecent({ limit: 2 }).map((it) => it.address),
        [CONTRACT_C, CONTRACT_B],
      );
    });

    it('skips the offset', () => {
      assert.deepEqual(
        store.listRecent({ limit: 2, offset: 1 }).map((it) => it.address),
        [CONTRACT_B, CONTRACT_A],
      );
    });

    it('returns only the kept contracts with keptOnly', () => {
      assert.deepEqual(
        store.listRecent({ limit: 10, keptOnly: true }).map((it) => it.address),
        [CONTRACT_B],
      );
    });

    it('returns only the contracts of the party', () => {
      assert.deepEqual(
        store.listRecent({ limit: 10, party: OTHER_DEPLOYER }).map((it) => it.address),
        [CONTRACT_C],
      );
    });
  });

  it('counts the other contracts with the same skeleton', () => {
    store.insert(createTestContract({ address: CONTRACT_A }), null);
    store.insert(createTestContract({ address: CONTRACT_B }), null);
    store.insert(createTestContract({ address: CONTRACT_C, skeletonHash: 'other' }), null);

    assert.equal(store.countClones('skeleton-a', CONTRACT_A), 1);
    assert.equal(store.countClones('missing', CONTRACT_A), 0);
  });

  it('returns the statistics of the other contracts of a deployer', () => {
    store.insert(createTestContract({ address: CONTRACT_A, blockTime: 10 }), null);
    store.insert(createTestContract({ address: CONTRACT_B, blockTime: 20 }), null);

    assert.deepEqual(store.getDeployerStats(DEPLOYER, CONTRACT_B), {
      count: 1,
      lastBlockTime: 10,
    });
    assert.deepEqual(store.getDeployerStats(OTHER_DEPLOYER, CONTRACT_B), {
      count: 0,
      lastBlockTime: 0,
    });
  });

  it('sets the reason of a contract', () => {
    store.insert(createTestContract(), null);

    store.setReason(CONTRACT_A, 'watched');

    assert.equal(store.get(CONTRACT_A)?.reason, 'watched');
  });

  it('sets the label of a contract', () => {
    store.insert(createTestContract(), null);

    store.setLabel(CONTRACT_A, 'enemy v1');

    assert.equal(store.get(CONTRACT_A)?.label, 'enemy v1');
  });

  describe('delete', () => {
    it('deletes a contract and the code that no other contract has', () => {
      const contract = createTestContract({ reason: 'manual' });
      store.insert(contract, CODE);

      assert.equal(store.delete(CONTRACT_A), true);

      assert.equal(store.get(CONTRACT_A), undefined);
      assert.equal(store.readCode(contract.codeHash), undefined);
    });

    it('keeps the code that another contract has', () => {
      const contract = createTestContract({ reason: 'manual' });
      store.insert(contract, CODE);
      store.insert(createTestContract({ address: CONTRACT_B, reason: 'manual' }), CODE);

      store.delete(CONTRACT_A);

      assert.equal(store.readCode(contract.codeHash), CODE);
    });

    it('deletes the creation data and the decompilation of the deleted contract', () => {
      const contract = createTestContract({ reason: 'watched' });
      store.insert(contract, CODE);
      creationStore.insert(CONTRACT_A, '0x6080');
      decompilationStore.save(contract.codeHash, 'sevm@1', { source: 'code', error: null });

      store.delete(CONTRACT_A);

      assert.equal(creationStore.get(CONTRACT_A), undefined);
      assert.equal(decompilationStore.get(contract.codeHash, 'sevm@1'), undefined);
    });

    it('keeps the creation data and the decompilation of the other contracts', () => {
      const contract = createTestContract({ reason: 'watched' });
      store.insert(contract, CODE);
      store.insert(createTestContract({ address: CONTRACT_B, reason: 'watched' }), CODE);
      creationStore.insert(CONTRACT_B, '0x6080');
      decompilationStore.save(contract.codeHash, 'sevm@1', { source: 'code', error: null });

      store.delete(CONTRACT_A);

      assert.equal(creationStore.get(CONTRACT_B)?.initCode, '0x6080');
      assert.equal(decompilationStore.get(contract.codeHash, 'sevm@1')?.source, 'code');
    });

    it('returns false for a contract that is not recorded', () => {
      assert.equal(store.delete(CONTRACT_A), false);
    });
  });

  it('deletes the contracts of a party in any role', () => {
    store.insert(createTestContract({ address: CONTRACT_A }), CODE);
    store.insert(
      createTestContract({ address: CONTRACT_B, txFrom: OTHER_DEPLOYER, creator: DEPLOYER }),
      null,
    );
    store.insert(
      createTestContract({
        address: CONTRACT_C,
        txFrom: OTHER_DEPLOYER,
        creator: OTHER_DEPLOYER,
      }),
      null,
    );

    assert.equal(store.deleteByParty(DEPLOYER), 2);

    assert.equal(store.get(CONTRACT_A), undefined);
    assert.equal(store.get(CONTRACT_B), undefined);
    assert.notEqual(store.get(CONTRACT_C), undefined);
    assert.equal(store.deleteByParty(DEPLOYER), 0);
  });

  it('counts all the contracts and the kept ones', () => {
    store.insert(createTestContract({ address: CONTRACT_A }), null);
    store.insert(createTestContract({ address: CONTRACT_B, reason: 'similar' }), null);
    store.insert(createTestContract({ address: CONTRACT_C, reason: 'manual' }), null);

    assert.deepEqual(store.count(), { total: 3, kept: 2 });
  });

  it('counts zeros in an empty store', () => {
    assert.deepEqual(store.count(), { total: 0, kept: 0 });
  });

  describe('prune', () => {
    it('deletes the old contracts that have no reason to stay', () => {
      store.insert(createTestContract({ address: CONTRACT_A, blockTime: 10 }), null);
      store.insert(createTestContract({ address: CONTRACT_B, blockTime: 30 }), null);

      const deleted = store.prune(20);

      assert.equal(deleted, 1);
      assert.equal(store.get(CONTRACT_A), undefined);
      assert.notEqual(store.get(CONTRACT_B), undefined);
    });

    it('keeps an old contract with a reason', () => {
      store.insert(
        createTestContract({ address: CONTRACT_A, blockTime: 1, reason: 'similar' }),
        null,
      );
      store.insert(
        createTestContract({ address: CONTRACT_B, blockTime: 1, reason: 'manual' }),
        null,
      );
      store.insert(
        createTestContract({ address: CONTRACT_C, blockTime: 1, reason: 'watched' }),
        null,
      );

      assert.equal(store.prune(20), 0);
    });

    it('deletes the code that no contract has', () => {
      const kept = createTestContract({ address: CONTRACT_A, blockTime: 30 });
      const otherCode = createTestCode({ seed: 2 });
      const old = createTestContract({
        address: CONTRACT_B,
        blockTime: 10,
        codeHash: hashTestCode(otherCode),
      });
      store.insert(kept, CODE);
      store.insert(old, otherCode);

      store.prune(20);

      assert.equal(store.readCode(old.codeHash), undefined);
      assert.equal(store.readCode(kept.codeHash), CODE);
    });
  });
});
