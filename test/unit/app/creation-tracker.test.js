import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { CreationTracker } from '#src/app/creation-tracker.js';
import { TrackerSettings } from '#src/app/tracker-settings.js';
import { createContractStore } from '#src/infra/db/contract-store.js';
import { initDB } from '#src/infra/db/db.js';
import { createKeyValueStore } from '#src/infra/db/key-value-store.js';
import { WatchlistStore } from '#src/infra/db/watchlist-store.js';
import {
  createTestCode,
  createTestProxyCode,
  extendTestCode,
  hashTestCode,
} from '#test/_support/factories/bytecode.js';
import { createTestCreation, createTestScan } from '#test/_support/factories/creation.js';
import {
  CONTRACT_A,
  CONTRACT_B,
  CONTRACT_C,
  DEPLOYER,
  FACTORY,
  IMPLEMENTATION,
  OTHER_DEPLOYER,
} from '#test/_support/fixtures/addresses.js';
import { mockLogger } from '#test/_support/mocks/logger.js';

/**
 * @import { ContractReport } from '#src/app/creation-tracker.js'
 * @import { Address, Hex, TrackerMode } from '#src/app/domain/types.ts'
 */

const CODE = createTestCode({ seed: 1, length: 4000 });
const CODE_V2 = extendTestCode(CODE, 200);
const UNRELATED_CODE = createTestCode({ seed: 2, length: 4000 });

/**
 * Builds a tracker on real stores in memory.
 * @param {Object} [param]
 * @param {TrackerMode} [param.mode]
 * @param {Record<Address, Hex>} [param.chainCodes] code that the node returns by address
 */
const createTracker = ({ mode = 'watchlist', chainCodes = {} } = {}) => {
  const db = initDB({ path: ':memory:' }, mockLogger);
  const store = createContractStore(db);
  const watchlist = new WatchlistStore(db);
  const settings = new TrackerSettings({
    store: createKeyValueStore(db),
    defaults: { mode, threshold: 80 },
  });
  const readCode = mock.fn(async (/** @type {Address} */ address) => chainCodes[address] ?? '0x');
  const tracker = new CreationTracker({
    store,
    watchlist,
    settings,
    readCode,
    hashCode: hashTestCode,
    config: { maxMatches: 3, minMatchScore: 0.2, minShingles: 100 },
    logger: mockLogger,
  });
  /** @type {ContractReport[]} */
  const reports = [];
  tracker.on('ContractDetected', (report) => reports.push(report));
  tracker.start();
  return { tracker, store, watchlist, settings, readCode, reports };
};

describe('CreationTracker', () => {
  describe('handleBlock in mode watchlist', () => {
    it('reports a creation of a watched sender', () => {
      const { tracker, watchlist, store, reports } = createTracker();
      watchlist.add({ address: DEPLOYER, label: 'enemy' });

      const detected = tracker.handleBlock(createTestScan([createTestCreation({ code: CODE })]));

      assert.equal(detected, 1);
      assert.equal(reports.length, 1);
      assert.equal(reports[0].contract.address, CONTRACT_A);
      assert.equal(reports[0].contract.reason, 'watched');
      assert.equal(reports[0].watch?.role, 'deployer');
      assert.equal(reports[0].watch?.entry.label, 'enemy');
      assert.equal(store.get(CONTRACT_A)?.blockNumber, 100);
      assert.equal(store.readCode(hashTestCode(CODE)), CODE);
    });

    it('gives the creation of the scan with the report', () => {
      const { tracker, watchlist } = createTracker();
      watchlist.add({ address: DEPLOYER });
      const creation = createTestCreation({ code: CODE, initCode: '0x6080aabb' });
      /** @type {unknown[]} */
      const creations = [];
      tracker.on('ContractDetected', (_report, detected) => creations.push(detected));

      tracker.handleBlock(createTestScan([creation]));

      assert.deepEqual(creations, [creation]);
    });

    it('reports a creation of a watched factory', () => {
      const { tracker, watchlist, reports } = createTracker();
      watchlist.add({ address: FACTORY });

      tracker.handleBlock(
        createTestScan([
          createTestCreation({ txFrom: OTHER_DEPLOYER, creator: FACTORY, txTo: FACTORY }),
        ]),
      );

      assert.equal(reports[0].watch?.role, 'factory');
    });

    it('reports a creation in a transaction to a watched address', () => {
      const { tracker, watchlist, reports } = createTracker();
      watchlist.add({ address: FACTORY });

      tracker.handleBlock(
        createTestScan([
          createTestCreation({ txFrom: OTHER_DEPLOYER, creator: OTHER_DEPLOYER, txTo: FACTORY }),
        ]),
      );

      assert.equal(reports[0].watch?.role, 'target');
    });

    it('does not record a creation without a watched party', () => {
      const { tracker, store, reports } = createTracker();

      const detected = tracker.handleBlock(createTestScan([createTestCreation()]));

      assert.equal(detected, 0);
      assert.deepEqual(reports, []);
      assert.equal(store.get(CONTRACT_A), undefined);
    });

    it('does not report the same contract a second time', () => {
      const { tracker, watchlist, reports } = createTracker();
      watchlist.add({ address: DEPLOYER });
      const scan = createTestScan([createTestCreation()]);

      tracker.handleBlock(scan);
      const detected = tracker.handleBlock(scan);

      assert.equal(detected, 0);
      assert.equal(reports.length, 1);
    });
  });

  describe('match to previous', () => {
    it('gives no matches for the first contract', () => {
      const { tracker, watchlist, reports } = createTracker();
      watchlist.add({ address: DEPLOYER });

      tracker.handleBlock(createTestScan([createTestCreation({ code: CODE })]));

      assert.deepEqual(reports[0].matches, []);
      assert.equal(reports[0].contract.matchScore, null);
    });

    it('matches an identical code of an earlier contract', () => {
      const { tracker, watchlist, reports } = createTracker();
      watchlist.add({ address: DEPLOYER });
      tracker.handleBlock(createTestScan([createTestCreation({ code: CODE })]));

      tracker.handleBlock(
        createTestScan([createTestCreation({ address: CONTRACT_B, code: CODE })], {
          blockNumber: 101,
        }),
      );

      const [match] = reports[1].matches;
      assert.equal(match.contract.address, CONTRACT_A);
      assert.equal(match.score, 1);
      assert.equal(match.identical, true);
      assert.equal(reports[1].contract.matchAddress, CONTRACT_A);
      assert.equal(reports[1].cloneCount, 1);
      assert.equal(reports[1].deployer.count, 1);
    });

    it('gives a partial score to a changed code', () => {
      const { tracker, watchlist, reports } = createTracker();
      watchlist.add({ address: DEPLOYER });
      tracker.handleBlock(createTestScan([createTestCreation({ code: CODE })]));

      tracker.handleBlock(
        createTestScan([createTestCreation({ address: CONTRACT_B, code: CODE_V2 })]),
      );

      const [match] = reports[1].matches;
      assert.ok(match.score > 0.9 && match.score < 1, `score ${match.score}`);
      assert.equal(match.identical, false);
    });

    it('gives one match with the copy count for contracts with the same code', () => {
      const { tracker, watchlist, reports } = createTracker();
      watchlist.add({ address: DEPLOYER });
      tracker.handleBlock(createTestScan([createTestCreation({ code: CODE })]));
      tracker.handleBlock(
        createTestScan([createTestCreation({ address: CONTRACT_B, code: CODE })], {
          blockNumber: 101,
        }),
      );

      tracker.handleBlock(
        createTestScan([createTestCreation({ address: CONTRACT_C, code: CODE })], {
          blockNumber: 102,
        }),
      );

      assert.equal(reports[2].matches.length, 1);
      assert.equal(reports[2].matches[0].copies, 2);
      assert.equal(reports[2].matches[0].contract.address, CONTRACT_B);
    });

    it('sorts the matches by score, best first', () => {
      const { tracker, watchlist, reports } = createTracker();
      watchlist.add({ address: DEPLOYER });
      tracker.handleBlock(
        createTestScan([
          createTestCreation({ address: CONTRACT_A, code: CODE_V2 }),
          createTestCreation({ address: CONTRACT_B, code: CODE }),
        ]),
      );

      tracker.handleBlock(
        createTestScan([createTestCreation({ address: CONTRACT_C, code: CODE })]),
      );

      assert.deepEqual(
        reports[2].matches.map((it) => it.contract.address),
        [CONTRACT_B, CONTRACT_A],
      );
    });

    it('does not list a match below minMatchScore', () => {
      const { tracker, watchlist, reports } = createTracker();
      watchlist.add({ address: DEPLOYER });
      tracker.handleBlock(createTestScan([createTestCreation({ code: CODE })]));

      tracker.handleBlock(
        createTestScan([createTestCreation({ address: CONTRACT_B, code: UNRELATED_CODE })]),
      );

      assert.deepEqual(reports[1].matches, []);
      assert.equal(reports[1].contract.matchScore, null);
    });

    it('fingerprints the init code of a contract without runtime code', () => {
      const { tracker, watchlist, reports } = createTracker();
      watchlist.add({ address: DEPLOYER });

      tracker.handleBlock(createTestScan([createTestCreation({ code: '0x', initCode: CODE })]));

      assert.equal(reports[0].contract.codeKind, 'init');
      assert.equal(reports[0].contract.codeSize, 4000);
    });
  });

  describe('handleBlock in mode all', () => {
    it('records a creation without a watched party and gives no alert', () => {
      const { tracker, store, reports } = createTracker({ mode: 'all' });

      const detected = tracker.handleBlock(createTestScan([createTestCreation({ code: CODE })]));

      assert.equal(detected, 0);
      assert.deepEqual(reports, []);
      assert.equal(store.get(CONTRACT_A)?.reason, null);
      assert.equal(store.readCode(hashTestCode(CODE)), undefined);
    });

    it('reports a similar code of an unknown deployer', () => {
      const { tracker, watchlist, store, reports } = createTracker({ mode: 'all' });
      watchlist.add({ address: DEPLOYER });
      tracker.handleBlock(createTestScan([createTestCreation({ code: CODE })]));

      tracker.handleBlock(
        createTestScan([
          createTestCreation({
            address: CONTRACT_B,
            txFrom: OTHER_DEPLOYER,
            creator: OTHER_DEPLOYER,
            code: CODE_V2,
          }),
        ]),
      );

      assert.equal(reports.length, 2);
      assert.equal(reports[1].contract.reason, 'similar');
      assert.equal(reports[1].watch, null);
      assert.equal(reports[1].matches[0].contract.address, CONTRACT_A);
      assert.equal(store.readCode(hashTestCode(CODE_V2)), CODE_V2);
    });

    it('does not report a code below the threshold', () => {
      const { tracker, watchlist, settings, reports } = createTracker({ mode: 'all' });
      watchlist.add({ address: DEPLOYER });
      settings.setThreshold(99);
      tracker.handleBlock(createTestScan([createTestCreation({ code: CODE })]));

      tracker.handleBlock(
        createTestScan([
          createTestCreation({
            address: CONTRACT_B,
            txFrom: OTHER_DEPLOYER,
            creator: OTHER_DEPLOYER,
            code: CODE_V2,
          }),
        ]),
      );

      assert.equal(reports.length, 1);
    });

    it('does not report an unrelated code', () => {
      const { tracker, watchlist, reports } = createTracker({ mode: 'all' });
      watchlist.add({ address: DEPLOYER });
      tracker.handleBlock(createTestScan([createTestCreation({ code: CODE })]));

      tracker.handleBlock(
        createTestScan([
          createTestCreation({
            address: CONTRACT_B,
            txFrom: OTHER_DEPLOYER,
            creator: OTHER_DEPLOYER,
            code: UNRELATED_CODE,
          }),
        ]),
      );

      assert.equal(reports.length, 1);
    });

    it('does not report a similar code that is smaller than minShingles', () => {
      const { tracker, watchlist, reports } = createTracker({ mode: 'all' });
      const smallCode = createTestCode({ seed: 3, length: 40 });
      watchlist.add({ address: DEPLOYER });
      tracker.handleBlock(createTestScan([createTestCreation({ code: smallCode })]));

      tracker.handleBlock(
        createTestScan([
          createTestCreation({
            address: CONTRACT_B,
            txFrom: OTHER_DEPLOYER,
            creator: OTHER_DEPLOYER,
            code: smallCode,
          }),
        ]),
      );

      assert.equal(reports.length, 1);
    });

    it('reports a minimal proxy of a reference implementation', () => {
      const { tracker, watchlist, reports } = createTracker({ mode: 'all' });
      const proxyCode = createTestProxyCode(IMPLEMENTATION);
      watchlist.add({ address: DEPLOYER });
      tracker.handleBlock(createTestScan([createTestCreation({ code: proxyCode })]));

      tracker.handleBlock(
        createTestScan([
          createTestCreation({
            address: CONTRACT_B,
            txFrom: OTHER_DEPLOYER,
            creator: OTHER_DEPLOYER,
            code: proxyCode,
          }),
        ]),
      );

      assert.equal(reports[1].contract.reason, 'similar');
      assert.equal(reports[1].contract.proxyImpl, IMPLEMENTATION);
    });

    it('keeps a similar contract and compares the next contracts with it', () => {
      const { tracker, watchlist, store, reports } = createTracker({ mode: 'all' });
      watchlist.add({ address: DEPLOYER });
      tracker.handleBlock(createTestScan([createTestCreation({ code: CODE })]));
      tracker.handleBlock(
        createTestScan([
          createTestCreation({
            address: CONTRACT_B,
            txFrom: OTHER_DEPLOYER,
            creator: OTHER_DEPLOYER,
            code: CODE_V2,
          }),
        ]),
      );
      assert.equal(tracker.referenceCodeCount, 2);

      tracker.handleBlock(
        createTestScan([
          createTestCreation({
            address: CONTRACT_C,
            txFrom: OTHER_DEPLOYER,
            creator: OTHER_DEPLOYER,
            code: CODE_V2,
          }),
        ]),
      );

      assert.deepEqual(
        reports[2].matches.map((it) => [it.contract.address, it.identical]),
        [
          [CONTRACT_B, true],
          [CONTRACT_A, false],
        ],
      );
      assert.equal(store.get(CONTRACT_C)?.reason, 'similar');
    });

    it('does not keep a contract that gave no alert', () => {
      const { tracker, watchlist } = createTracker({ mode: 'all' });
      watchlist.add({ address: DEPLOYER });
      tracker.handleBlock(createTestScan([createTestCreation({ code: CODE })]));

      tracker.handleBlock(
        createTestScan([
          createTestCreation({
            address: CONTRACT_B,
            txFrom: OTHER_DEPLOYER,
            creator: OTHER_DEPLOYER,
            code: UNRELATED_CODE,
          }),
        ]),
      );

      assert.equal(tracker.referenceCodeCount, 1);
    });
  });

  describe('watchlist changes', () => {
    it('keeps the recorded contracts of a new watched address and reads their code', async () => {
      const { tracker, watchlist, store, readCode } = createTracker({
        mode: 'all',
        chainCodes: { [CONTRACT_A]: CODE },
      });
      tracker.handleBlock(createTestScan([createTestCreation({ code: CODE })]));
      assert.equal(tracker.referenceCodeCount, 0);

      watchlist.add({ address: DEPLOYER });
      assert.equal(store.get(CONTRACT_A)?.reason, 'watched');
      await tracker.whenAdopted();

      assert.equal(readCode.mock.callCount(), 1);
      assert.equal(tracker.referenceCodeCount, 1);
    });

    it('does not compare with a contract whose code cannot be read', async () => {
      const { tracker, watchlist, store } = createTracker({ mode: 'all' });
      tracker.handleBlock(createTestScan([createTestCreation({ code: CODE })]));

      watchlist.add({ address: DEPLOYER });
      await tracker.whenAdopted();

      assert.equal(store.get(CONTRACT_A)?.reason, 'watched');
      assert.equal(tracker.referenceCodeCount, 0);
    });

    it('still compares with the contracts of an address after its removal', () => {
      const { tracker, watchlist, reports } = createTracker({ mode: 'all' });
      watchlist.add({ address: DEPLOYER });
      tracker.handleBlock(createTestScan([createTestCreation({ code: CODE })]));

      watchlist.remove(DEPLOYER);
      tracker.handleBlock(
        createTestScan([createTestCreation({ address: CONTRACT_B, code: CODE_V2 })]),
      );

      assert.equal(reports[1].contract.reason, 'similar');
      assert.equal(reports[1].watch, null);
      assert.equal(reports[1].matches[0].contract.address, CONTRACT_A);
    });

    it('deletes the contracts of an address by request', () => {
      const { tracker, watchlist, store } = createTracker();
      watchlist.add({ address: DEPLOYER });
      tracker.handleBlock(
        createTestScan([
          createTestCreation({ code: CODE }),
          createTestCreation({ address: CONTRACT_B, code: CODE_V2 }),
        ]),
      );

      const deleted = tracker.removeContractsOf(DEPLOYER);

      assert.equal(deleted, 2);
      assert.equal(store.get(CONTRACT_A), undefined);
      assert.equal(tracker.referenceCodeCount, 0);
    });

    it('loads the kept contracts of the store on start', () => {
      const first = createTracker();
      first.watchlist.add({ address: DEPLOYER });
      first.tracker.handleBlock(createTestScan([createTestCreation({ code: CODE })]));

      const second = new CreationTracker({
        store: first.store,
        watchlist: first.watchlist,
        settings: first.settings,
        readCode: first.readCode,
        hashCode: hashTestCode,
        config: { maxMatches: 3, minMatchScore: 0.2, minShingles: 100 },
        logger: mockLogger,
      });
      second.start();

      assert.equal(second.referenceCodeCount, 1);
    });
  });

  describe('inspect', () => {
    it('returns the report of a recorded contract without itself in the matches', async () => {
      const { tracker, watchlist } = createTracker();
      watchlist.add({ address: DEPLOYER, label: 'enemy' });
      tracker.handleBlock(createTestScan([createTestCreation({ code: CODE })]));

      const report = await tracker.inspect(CONTRACT_A);

      assert.equal(report?.contract.address, CONTRACT_A);
      assert.equal(report?.watch?.entry.label, 'enemy');
      assert.deepEqual(report?.matches, []);
    });

    it('reads the code of an unknown contract from the chain and does not record it', async () => {
      const { tracker, watchlist, store } = createTracker({
        chainCodes: { [CONTRACT_B]: CODE_V2 },
      });
      watchlist.add({ address: DEPLOYER });
      tracker.handleBlock(createTestScan([createTestCreation({ code: CODE })]));

      const report = await tracker.inspect(CONTRACT_B);

      assert.equal(report?.contract.kind, 'manual');
      assert.equal(report?.matches[0].contract.address, CONTRACT_A);
      assert.equal(store.get(CONTRACT_B), undefined);
    });

    it('returns null for an address without code', async () => {
      const { tracker } = createTracker();

      assert.equal(await tracker.inspect(CONTRACT_A), null);
    });
  });

  describe('contracts added and removed by hand', () => {
    it('records an unknown contract with the reason manual and its label', async () => {
      const { tracker, store } = createTracker({ chainCodes: { [CONTRACT_A]: CODE } });

      const result = await tracker.addContract(CONTRACT_A, 'enemy v1');

      assert.equal(result.ok, true);
      assert.equal(store.get(CONTRACT_A)?.label, 'enemy v1');
      assert.equal(store.get(CONTRACT_A)?.reason, 'manual');
      assert.equal(store.get(CONTRACT_A)?.kind, 'manual');
      assert.equal(tracker.referenceCodeCount, 1);
    });

    it('compares new contracts with a contract added by hand', async () => {
      const { tracker, reports } = createTracker({
        mode: 'all',
        chainCodes: { [CONTRACT_A]: CODE },
      });
      await tracker.addContract(CONTRACT_A);

      tracker.handleBlock(
        createTestScan([createTestCreation({ address: CONTRACT_B, code: CODE_V2 })]),
      );

      assert.equal(reports[0].contract.reason, 'similar');
      assert.equal(reports[0].matches[0].contract.address, CONTRACT_A);
    });

    it('keeps a recorded contract with its creation data and reads its code', async () => {
      const { tracker, store } = createTracker({
        mode: 'all',
        chainCodes: { [CONTRACT_A]: CODE },
      });
      tracker.handleBlock(createTestScan([createTestCreation({ code: CODE })]));

      const result = await tracker.addContract(CONTRACT_A);

      assert.equal(result.ok, true);
      assert.equal(store.get(CONTRACT_A)?.reason, 'manual');
      assert.equal(store.get(CONTRACT_A)?.blockNumber, 100);
      assert.equal(store.get(CONTRACT_A)?.kind, 'direct');
      assert.equal(tracker.referenceCodeCount, 1);
    });

    it('does not change the reason or the label of a kept contract without a new label', async () => {
      const { tracker, watchlist, store } = createTracker();
      watchlist.add({ address: DEPLOYER });
      tracker.handleBlock(createTestScan([createTestCreation({ code: CODE })]));
      await tracker.addContract(CONTRACT_A, 'first label');

      await tracker.addContract(CONTRACT_A);

      assert.equal(store.get(CONTRACT_A)?.reason, 'watched');
      assert.equal(store.get(CONTRACT_A)?.label, 'first label');
    });

    it('rejects an address without code', async () => {
      const { tracker } = createTracker();

      const result = await tracker.addContract(CONTRACT_A);

      assert.deepEqual(result, { ok: false, reason: `${CONTRACT_A} has no code` });
    });

    it('deletes a contract, and new code is not compared with it any more', async () => {
      const { tracker, store } = createTracker({ chainCodes: { [CONTRACT_A]: CODE } });
      await tracker.addContract(CONTRACT_A);

      const result = tracker.removeContract(CONTRACT_A);

      assert.deepEqual(result, { ok: true });
      assert.equal(store.get(CONTRACT_A), undefined);
      assert.equal(tracker.referenceCodeCount, 0);
    });

    it('rejects the removal of a contract that is not recorded', () => {
      const { tracker } = createTracker();

      assert.deepEqual(tracker.removeContract(CONTRACT_A), {
        ok: false,
        reason: 'contract is not recorded',
      });
    });
  });
});
