import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ContractExplorer } from '#src/app/contract-explorer.js';
import { createContractStore } from '#src/infra/db/contract-store.js';
import { createCreationStore } from '#src/infra/db/creation-store.js';
import { initDB } from '#src/infra/db/db.js';
import { createDecompilationStore } from '#src/infra/db/decompilation-store.js';
import { hashTestCode } from '#test/_support/factories/bytecode.js';
import { createTestContract } from '#test/_support/factories/creation.js';
import {
  CONTRACT_A,
  CONTRACT_B,
  CONTRACT_C,
  DEPLOYER,
  FACTORY,
} from '#test/_support/fixtures/addresses.js';
import { createTestDecompiler, diffTestLines } from '#test/_support/mocks/analysis.js';
import { mockLogger } from '#test/_support/mocks/logger.js';

/**
 * @import { Address, Contract, Decompilation, Hex, StorageDump } from '#src/app/domain/types.ts'
 * @import { DiffLines, DumpStorage, ReadStorage } from '#src/app/types/core.ts'
 */

/** PUSH1 1, PUSH1 2, ADD */
const CODE = '0x6001600201';
/** The same opcodes with other data of the second PUSH. */
const CODE_OTHER_CONSTANT = '0x6001600301';
/** `CODE` with a STOP at the end. */
const CODE_LONGER = '0x600160020100';
/** PUSH4 selector, EQ: the dispatcher of one function. */
const CODE_WITH_SELECTOR = '0x63a9059cbb14';
/** Compiler metadata: a CBOR map of 4 bytes and its length. */
const METADATA = 'a16162000004';

/**
 * @param {number | bigint | string} value number, or hex text with the `0x` prefix
 * @returns {Hex} 32-byte word
 */
const toWord = (value) => `0x${BigInt(value).toString(16).padStart(64, '0')}`;

/** Slot of `mapping[key]` for a mapping at the base slot, with the hash of the tests. */
const toMappingSlot = (/** @type {Address} */ key, /** @type {number} */ base) =>
  hashTestCode(/** @type {Hex} */ (`${toWord(key)}${toWord(base).slice(2)}`));

/**
 * @param {[slot: Hex, value: Hex][]} slots
 * @param {Partial<StorageDump>} [overrides]
 * @returns {StorageDump} dump of a node that does not keep the slot numbers
 */
const createDump = (slots, overrides = {}) => ({
  blockNumber: 500,
  entries: slots.map(([slot, value]) => ({ hashedKey: hashTestCode(slot), slot: null, value })),
  nextKey: null,
  ...overrides,
});

/**
 * Builds an explorer on real stores in memory.
 * @param {Object} [param]
 * @param {Record<Hex, Decompilation>} [param.decompilations] results of the decompiler by code
 * @param {DiffLines} [param.diffLines]
 * @param {ReadStorage} [param.readStorage]
 * @param {DumpStorage} [param.dumpStorage] not set: the node has no storage dump
 * @param {number} [param.maxStorageSlots]
 */
const createExplorer = ({
  decompilations,
  diffLines = diffTestLines,
  readStorage = async (_address, slots) => slots.map(() => toWord(0)),
  dumpStorage = async () => null,
  maxStorageSlots = 100,
} = {}) => {
  const db = initDB({ path: ':memory:' }, mockLogger);
  const store = createContractStore(db);
  const creationStore = createCreationStore(db);
  const decompiler = createTestDecompiler(decompilations);
  const explorer = new ContractExplorer({
    store,
    creationStore,
    decompilationStore: createDecompilationStore(db),
    decompiler,
    diffLines,
    readStorage,
    dumpStorage,
    hash: hashTestCode,
    config: { maxStorageSlots, storagePageSize: 50, diffContext: 1 },
  });

  /**
   * Records a kept contract with its code.
   * @param {Address} address
   * @param {Hex} code
   * @param {Partial<Contract>} [overrides]
   */
  const keep = (address, code, overrides = {}) => {
    const contract = createTestContract({
      address,
      codeHash: hashTestCode(code),
      codeSize: (code.length - 2) / 2,
      reason: 'watched',
      ...overrides,
    });
    store.insert(contract, code);
    return contract;
  };

  return { explorer, store, creationStore, decompiler, keep };
};

describe('ContractExplorer', () => {
  describe('listContracts', () => {
    it('returns the kept contracts, the newest first, with their number', () => {
      const { explorer, store, keep } = createExplorer();
      keep(CONTRACT_A, CODE, { blockNumber: 1 });
      keep(CONTRACT_B, CODE, { blockNumber: 2 });
      store.insert(createTestContract({ address: CONTRACT_C, blockNumber: 3 }), null);

      const { contracts, total } = explorer.listContracts({ limit: 10, offset: 0 });

      assert.deepEqual(
        contracts.map((it) => it.address),
        [CONTRACT_B, CONTRACT_A],
      );
      assert.equal(total, 2);
    });

    it('returns the page that the offset selects', () => {
      const { explorer, keep } = createExplorer();
      keep(CONTRACT_A, CODE, { blockNumber: 1 });
      keep(CONTRACT_B, CODE, { blockNumber: 2 });

      const { contracts, total } = explorer.listContracts({ limit: 1, offset: 1 });

      assert.deepEqual(
        contracts.map((it) => it.address),
        [CONTRACT_A],
      );
      assert.equal(total, 2);
    });
  });

  describe('getContractView', () => {
    it('returns null for an address that is not recorded', async () => {
      const { explorer } = createExplorer();

      assert.equal(await explorer.getContractView(CONTRACT_A), null);
    });

    it('returns the code of a kept contract with its opcodes and selectors', async () => {
      const { explorer, keep } = createExplorer();
      const contract = keep(CONTRACT_A, `${CODE_WITH_SELECTOR}${METADATA}`);

      const view = await explorer.getContractView(CONTRACT_A);

      assert.deepEqual(view?.contract, contract);
      assert.equal(view?.code, `${CODE_WITH_SELECTOR}${METADATA}`);
      assert.deepEqual(view?.disassembly, {
        instructions: [
          { pc: 0, name: 'PUSH4', data: '0xa9059cbb' },
          { pc: 5, name: 'EQ', data: '' },
        ],
        metadata: `0x${METADATA}`,
      });
      assert.deepEqual(view?.selectors, ['a9059cbb']);
    });

    it('returns a contract whose code is not stored without code and decompilation', async () => {
      const { explorer, store, decompiler } = createExplorer();
      store.insert(createTestContract(), null);

      const view = await explorer.getContractView(CONTRACT_A);

      assert.equal(view?.code, null);
      assert.equal(view?.disassembly, null);
      assert.equal(view?.decompilation, null);
      assert.deepEqual(decompiler.calls, []);
    });

    it('returns the decompiled source of the code', async () => {
      const { explorer, keep } = createExplorer({
        decompilations: { [CODE]: { source: 'contract C {}', error: null } },
      });
      keep(CONTRACT_A, CODE);

      const view = await explorer.getContractView(CONTRACT_A);

      assert.deepEqual(view?.decompilation, { source: 'contract C {}', error: null });
    });

    it('decompiles a code one time for all the contracts that have it', async () => {
      const { explorer, decompiler, keep } = createExplorer();
      keep(CONTRACT_A, CODE);
      keep(CONTRACT_B, CODE);

      await explorer.getContractView(CONTRACT_A);
      await explorer.getContractView(CONTRACT_A);
      const view = await explorer.getContractView(CONTRACT_B);

      assert.deepEqual(decompiler.calls, [CODE]);
      assert.equal(view?.decompilation?.source, `// ${CODE}`);
    });

    it('does not run the decompiler again for a code that it could not read', async () => {
      const { explorer, decompiler, keep } = createExplorer({
        decompilations: { [CODE]: { source: null, error: 'stack underflow' } },
      });
      keep(CONTRACT_A, CODE);

      await explorer.getContractView(CONTRACT_A);
      const view = await explorer.getContractView(CONTRACT_A);

      assert.deepEqual(decompiler.calls, [CODE]);
      assert.deepEqual(view?.decompilation, { source: null, error: 'stack underflow' });
    });

    it('returns no creation data and no storage for a contract without a creation record', async () => {
      const { explorer, keep } = createExplorer();
      keep(CONTRACT_A, CODE);

      const view = await explorer.getContractView(CONTRACT_A);

      assert.equal(view?.creation, null);
      assert.equal(view?.constructorArgs, null);
      assert.equal(view?.storage, null);
    });

    it('returns the creation data with the constructor arguments', async () => {
      const { explorer, creationStore, keep } = createExplorer();
      keep(CONTRACT_A, CODE);
      const args = toWord(1000);
      creationStore.insert(CONTRACT_A, `0x6080${CODE.slice(2)}${args.slice(2)}`);
      creationStore.saveState(CONTRACT_A, { txInput: '0xdeadbeef', storage: null });

      const view = await explorer.getContractView(CONTRACT_A);

      assert.equal(view?.creation?.txInput, '0xdeadbeef');
      assert.equal(view?.constructorArgs, args);
    });

    it('does not look for constructor arguments in a contract that has init code only', async () => {
      const { explorer, creationStore, keep } = createExplorer();
      keep(CONTRACT_A, CODE, { codeKind: 'init' });
      creationStore.insert(CONTRACT_A, CODE);

      const view = await explorer.getContractView(CONTRACT_A);

      assert.equal(view?.constructorArgs, null);
    });

    it('returns the slots that the creation wrote and does not ask the node', async () => {
      let nodeReads = 0;
      const { explorer, creationStore, keep } = createExplorer({
        readStorage: async () => {
          nodeReads++;
          return null;
        },
        dumpStorage: async () => {
          nodeReads++;
          return null;
        },
      });
      keep(CONTRACT_A, CODE);
      creationStore.insert(CONTRACT_A, CODE);
      const storage = [
        { slot: toWord(1), value: toWord(10) },
        { slot: toWord(2), value: toWord(20) },
      ];
      creationStore.saveState(CONTRACT_A, { txInput: null, storage });

      const view = await explorer.getContractView(CONTRACT_A);

      assert.deepEqual(view?.storage, { slots: storage, total: 2 });
      assert.equal(nodeReads, 0);
    });

    it('returns at most the configured number of slots and the number of all of them', async () => {
      const { explorer, creationStore, keep } = createExplorer({ maxStorageSlots: 2 });
      keep(CONTRACT_A, CODE);
      creationStore.insert(CONTRACT_A, CODE);
      creationStore.saveState(CONTRACT_A, {
        txInput: null,
        storage: [1, 2, 3].map((slot) => ({ slot: toWord(slot), value: toWord(1) })),
      });

      const view = await explorer.getContractView(CONTRACT_A);

      assert.deepEqual(
        view?.storage?.slots.map((it) => it.slot),
        [toWord(1), toWord(2)],
      );
      assert.equal(view?.storage?.total, 3);
    });

    it('returns the kept contract that was the best match at creation', async () => {
      const { explorer, keep } = createExplorer();
      const match = keep(CONTRACT_B, CODE);
      keep(CONTRACT_A, CODE_LONGER, { matchAddress: CONTRACT_B, matchScore: 0.9 });

      const view = await explorer.getContractView(CONTRACT_A);

      assert.deepEqual(view?.match, match);
    });

    it('returns no match if the matched contract is not recorded any more', async () => {
      const { explorer, keep } = createExplorer();
      keep(CONTRACT_A, CODE, { matchAddress: CONTRACT_B, matchScore: 0.9 });

      const view = await explorer.getContractView(CONTRACT_A);

      assert.equal(view?.match, null);
    });
  });

  describe('getStorageView', () => {
    it('returns null for an address that is not recorded', async () => {
      const { explorer } = createExplorer();

      assert.equal(await explorer.getStorageView(CONTRACT_A, null), null);
    });

    it('asks the node for a page of the storage from the given key', async () => {
      /** @type {unknown[][]} */
      const calls = [];
      const { explorer, keep } = createExplorer({
        dumpStorage: async (...args) => {
          calls.push(args);
          return createDump([], { nextKey: '0xbbbb' });
        },
      });
      keep(CONTRACT_A, CODE);

      const view = await explorer.getStorageView(CONTRACT_A, '0xaaaa');

      assert.deepEqual(calls, [[CONTRACT_A, '0xaaaa', 50]]);
      assert.equal(view?.source, 'dump');
      assert.equal(view?.blockNumber, 500);
      assert.equal(view?.nextKey, '0xbbbb');
    });

    it('finds the number of a state variable slot that the node gives only as a hash', async () => {
      const { explorer, keep } = createExplorer({
        dumpStorage: async () => createDump([[toWord(3), toWord(1000)]]),
      });
      keep(CONTRACT_A, CODE);

      const view = await explorer.getStorageView(CONTRACT_A, null);

      assert.deepEqual(view?.rows, [
        { label: { kind: 'variable', slot: toWord(3) }, value: toWord(1000), atCreation: null },
      ]);
    });

    it('finds the key of a mapping entry among the parties of the creation', async () => {
      const slot = toMappingSlot(DEPLOYER, 1);
      const { explorer, keep } = createExplorer({
        dumpStorage: async () => createDump([[slot, toWord(77)]]),
      });
      keep(CONTRACT_A, CODE, { txFrom: DEPLOYER });

      const view = await explorer.getStorageView(CONTRACT_A, null);

      assert.deepEqual(view?.rows[0].label, { kind: 'mapping', slot, base: 1, keys: [DEPLOYER] });
    });

    it('finds the key of a mapping entry among the addresses in the storage values', async () => {
      const slot = toMappingSlot(FACTORY, 1);
      const { explorer, keep } = createExplorer({
        dumpStorage: async () =>
          createDump([
            [toWord(0), toWord(FACTORY)],
            [slot, toWord(77)],
          ]),
      });
      keep(CONTRACT_A, CODE, { txFrom: DEPLOYER });

      const view = await explorer.getStorageView(CONTRACT_A, null);

      assert.deepEqual(view?.rows[1].label, { kind: 'mapping', slot, base: 1, keys: [FACTORY] });
    });

    it('lists the state variables first and a slot with an unknown number last', async () => {
      const { explorer, keep } = createExplorer({
        dumpStorage: async () => ({
          blockNumber: 500,
          entries: [
            { hashedKey: '0x01', slot: null, value: toWord(1) },
            { hashedKey: hashTestCode(toMappingSlot(DEPLOYER, 1)), slot: null, value: toWord(2) },
            { hashedKey: hashTestCode(toWord(4)), slot: null, value: toWord(3) },
          ],
          nextKey: null,
        }),
      });
      keep(CONTRACT_A, CODE, { txFrom: DEPLOYER });

      const view = await explorer.getStorageView(CONTRACT_A, null);

      assert.deepEqual(
        view?.rows.map((it) => it.label.kind),
        ['variable', 'mapping', 'unknown'],
      );
    });

    it('uses the slot number that the node gives with the hashed key', async () => {
      const { explorer, keep } = createExplorer({
        dumpStorage: async () => ({
          blockNumber: 500,
          entries: [{ hashedKey: '0x01', slot: toWord(9), value: toWord(1) }],
          nextKey: null,
        }),
      });
      keep(CONTRACT_A, CODE);

      const view = await explorer.getStorageView(CONTRACT_A, null);

      assert.deepEqual(view?.rows[0].label, { kind: 'variable', slot: toWord(9) });
    });

    it('gives each slot its value after the creation transaction', async () => {
      // the creation record holds the number of a mapping slot whose key is not a known address
      const entrySlot = toMappingSlot(CONTRACT_C, 1);
      const { explorer, creationStore, keep } = createExplorer({
        dumpStorage: async () =>
          createDump([
            [toWord(3), toWord(1000)],
            [entrySlot, toWord(5)],
            [toWord(4), toWord(18)],
          ]),
      });
      keep(CONTRACT_A, CODE);
      creationStore.insert(CONTRACT_A, CODE);
      creationStore.saveState(CONTRACT_A, {
        txInput: null,
        storage: [
          { slot: toWord(3), value: toWord(900) },
          { slot: entrySlot, value: toWord(5) },
        ],
      });

      const view = await explorer.getStorageView(CONTRACT_A, null);

      assert.equal(view?.hasCreationStorage, true);
      assert.deepEqual(view?.rows, [
        {
          label: { kind: 'variable', slot: toWord(3) },
          value: toWord(1000),
          atCreation: toWord(900),
        },
        { label: { kind: 'variable', slot: toWord(4) }, value: toWord(18), atCreation: null },
        { label: { kind: 'variable', slot: entrySlot }, value: toWord(5), atCreation: toWord(5) },
      ]);
    });

    it('shows a slot of the creation that the full storage does not have with the value zero', async () => {
      const { explorer, creationStore, keep } = createExplorer({
        dumpStorage: async () => createDump([[toWord(3), toWord(1000)]]),
      });
      keep(CONTRACT_A, CODE);
      creationStore.insert(CONTRACT_A, CODE);
      creationStore.saveState(CONTRACT_A, {
        txInput: null,
        storage: [{ slot: toWord(8), value: toWord(1) }],
      });

      const view = await explorer.getStorageView(CONTRACT_A, null);

      assert.deepEqual(view?.rows[1], {
        label: { kind: 'variable', slot: toWord(8) },
        value: toWord(0),
        atCreation: toWord(1),
      });
    });

    it('does not add the slots of the creation to a page that is not the full storage', async () => {
      const { explorer, creationStore, keep } = createExplorer({
        dumpStorage: async () => createDump([[toWord(3), toWord(1000)]], { nextKey: '0xbbbb' }),
      });
      keep(CONTRACT_A, CODE);
      creationStore.insert(CONTRACT_A, CODE);
      creationStore.saveState(CONTRACT_A, {
        txInput: null,
        storage: [{ slot: toWord(8), value: toWord(1) }],
      });

      const firstPage = await explorer.getStorageView(CONTRACT_A, null);
      const nextPage = await explorer.getStorageView(CONTRACT_A, '0xaaaa');

      assert.equal(firstPage?.rows.length, 1);
      assert.equal(nextPage?.rows.length, 1);
    });

    it('reads the slots of the creation one by one if the node has no storage dump', async () => {
      /** @type {{address: Address, slots: Hex[]}[]} */
      const reads = [];
      const { explorer, creationStore, keep } = createExplorer({
        readStorage: async (address, slots) => {
          reads.push({ address, slots });
          return slots.map(() => toWord(11));
        },
      });
      keep(CONTRACT_A, CODE);
      creationStore.insert(CONTRACT_A, CODE);
      creationStore.saveState(CONTRACT_A, {
        txInput: null,
        storage: [{ slot: toWord(1), value: toWord(10) }],
      });

      const view = await explorer.getStorageView(CONTRACT_A, null);

      assert.equal(view?.source, 'slots');
      assert.equal(view?.blockNumber, null);
      assert.deepEqual(view?.rows, [
        { label: { kind: 'variable', slot: toWord(1) }, value: toWord(11), atCreation: toWord(10) },
      ]);
      assert.deepEqual(reads, [{ address: CONTRACT_A, slots: [toWord(1)] }]);
    });

    it('reads at most the configured number of slots one by one', async () => {
      /** @type {Hex[][]} */
      const reads = [];
      const { explorer, creationStore, keep } = createExplorer({
        maxStorageSlots: 2,
        readStorage: async (_address, slots) => {
          reads.push(slots);
          return slots.map(() => toWord(1));
        },
      });
      keep(CONTRACT_A, CODE);
      creationStore.insert(CONTRACT_A, CODE);
      creationStore.saveState(CONTRACT_A, {
        txInput: null,
        storage: [1, 2, 3].map((slot) => ({ slot: toWord(slot), value: toWord(1) })),
      });

      await explorer.getStorageView(CONTRACT_A, null);

      assert.deepEqual(reads, [[toWord(1), toWord(2)]]);
    });

    it('returns no rows if the node has no storage dump and the creation was not recorded', async () => {
      const { explorer, keep } = createExplorer();
      keep(CONTRACT_A, CODE);

      const view = await explorer.getStorageView(CONTRACT_A, null);

      assert.equal(view?.source, 'none');
      assert.deepEqual(view?.rows, []);
      assert.equal(view?.hasCreationStorage, false);
    });

    it('returns no rows if the node does not answer at all', async () => {
      const { explorer, creationStore, keep } = createExplorer({ readStorage: async () => null });
      keep(CONTRACT_A, CODE);
      creationStore.insert(CONTRACT_A, CODE);
      creationStore.saveState(CONTRACT_A, {
        txInput: null,
        storage: [{ slot: toWord(1), value: toWord(10) }],
      });

      const view = await explorer.getStorageView(CONTRACT_A, null);

      assert.equal(view?.source, 'none');
      assert.deepEqual(view?.rows, []);
    });
  });

  describe('getDiffView', () => {
    it('fails for a contract that is not recorded', async () => {
      const { explorer, keep } = createExplorer();
      keep(CONTRACT_A, CODE);

      const result = await explorer.getDiffView(CONTRACT_A, CONTRACT_B);

      assert.deepEqual(result, { ok: false, reason: `${CONTRACT_B} is not a recorded contract` });
    });

    it('fails for a contract whose code is not stored', async () => {
      const { explorer, store, keep } = createExplorer();
      keep(CONTRACT_A, CODE);
      store.insert(createTestContract({ address: CONTRACT_B }), null);

      const result = await explorer.getDiffView(CONTRACT_A, CONTRACT_B);

      assert.deepEqual(result, { ok: false, reason: `the code of ${CONTRACT_B} is not stored` });
    });

    it('returns both contracts and the similarity of their codes', async () => {
      const { explorer, keep } = createExplorer();
      const contract = keep(CONTRACT_A, CODE_OTHER_CONSTANT);
      const base = keep(CONTRACT_B, CODE);

      const result = await explorer.getDiffView(CONTRACT_A, CONTRACT_B);

      assert.ok(result.ok);
      assert.deepEqual(result.view.contract, contract);
      assert.deepEqual(result.view.base, base);
      assert.equal(result.view.similarity.score, 1);
      assert.equal(result.view.similarity.sameSkeleton, true);
      assert.equal(result.view.similarity.identical, false);
    });

    it('shows an opcode with other PUSH data as a changed line, not as a removed and an added one', async () => {
      const { explorer, keep } = createExplorer();
      keep(CONTRACT_A, CODE_OTHER_CONSTANT);
      keep(CONTRACT_B, CODE);

      const result = await explorer.getDiffView(CONTRACT_A, CONTRACT_B);

      assert.ok(result.ok && result.view.opcodes.ok);
      const { opcodes } = result.view;
      assert.deepEqual(opcodes.stats, { same: 2, changed: 1, removed: 0, added: 0 });
      assert.deepEqual(opcodes.items, [
        { kind: 'same', a: 0, b: 0 },
        { kind: 'changed', a: 1, b: 1 },
        { kind: 'same', a: 2, b: 2 },
      ]);
      // the base contract is the first side of the diff
      assert.deepEqual(opcodes.a[1], { label: '0002', text: 'PUSH1 0x02' });
      assert.deepEqual(opcodes.b[1], { label: '0002', text: 'PUSH1 0x03' });
    });

    it('shows the opcodes that the contract has and the base does not as added lines', async () => {
      const { explorer, keep } = createExplorer();
      keep(CONTRACT_A, CODE_LONGER);
      keep(CONTRACT_B, CODE);

      const result = await explorer.getDiffView(CONTRACT_A, CONTRACT_B);

      assert.ok(result.ok && result.view.opcodes.ok);
      const { opcodes } = result.view;
      assert.deepEqual(opcodes.stats, { same: 3, changed: 0, removed: 0, added: 1 });
      // one equal line before the change stays as its context
      assert.deepEqual(opcodes.items, [
        { kind: 'skip', count: 2 },
        { kind: 'same', a: 2, b: 2 },
        { kind: 'added', a: null, b: 3 },
      ]);
      assert.deepEqual(opcodes.b[3], { label: '0005', text: 'STOP' });
    });

    it('compares the decompiled sources of the two contracts by lines', async () => {
      const { explorer, keep } = createExplorer({
        decompilations: {
          [CODE]: { source: 'contract C {\n    uint a;\n}', error: null },
          [CODE_LONGER]: { source: 'contract C {\n    uint a;\n    uint b;\n}', error: null },
        },
      });
      keep(CONTRACT_A, CODE_LONGER);
      keep(CONTRACT_B, CODE);

      const result = await explorer.getDiffView(CONTRACT_A, CONTRACT_B);

      assert.ok(result.ok && result.view.source.ok);
      const { source } = result.view;
      assert.deepEqual(source.stats, { same: 3, changed: 0, removed: 0, added: 1 });
      assert.deepEqual(source.b[2], { label: '3', text: '    uint b;' });
      assert.deepEqual(source.items, [
        { kind: 'skip', count: 1 },
        { kind: 'same', a: 1, b: 1 },
        { kind: 'added', a: null, b: 2 },
        { kind: 'same', a: 2, b: 3 },
      ]);
    });

    it('takes source lines that differ only in the indent as equal', async () => {
      const { explorer, keep } = createExplorer({
        decompilations: {
          [CODE]: { source: 'a();\nb();', error: null },
          [CODE_LONGER]: { source: 'if (x) {\n    a();\n}\nb();', error: null },
        },
      });
      keep(CONTRACT_A, CODE_LONGER);
      keep(CONTRACT_B, CODE);

      const result = await explorer.getDiffView(CONTRACT_A, CONTRACT_B);

      assert.ok(result.ok && result.view.source.ok);
      assert.deepEqual(result.view.source.stats, { same: 2, changed: 0, removed: 0, added: 2 });
    });

    it('gives no source diff and the reason if the decompiler could not read a contract', async () => {
      const { explorer, keep } = createExplorer({
        decompilations: { [CODE]: { source: null, error: 'stack underflow' } },
      });
      keep(CONTRACT_A, CODE_LONGER);
      keep(CONTRACT_B, CODE);

      const result = await explorer.getDiffView(CONTRACT_A, CONTRACT_B);

      assert.ok(result.ok);
      assert.deepEqual(result.view.source, {
        ok: false,
        reason: `the decompiler could not read ${CONTRACT_B}: stack underflow`,
      });
      assert.equal(result.view.opcodes.ok, true);
    });

    it('gives no diff and the reason if the comparison takes too long', async () => {
      const { explorer, keep } = createExplorer({ diffLines: async () => null });
      keep(CONTRACT_A, CODE_LONGER);
      keep(CONTRACT_B, CODE);

      const result = await explorer.getDiffView(CONTRACT_A, CONTRACT_B);

      assert.ok(result.ok);
      assert.deepEqual(result.view.opcodes, {
        ok: false,
        reason: 'the comparison took too long',
      });
    });
  });
});
