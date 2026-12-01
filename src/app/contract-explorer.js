import {
  compareFingerprints,
  createFingerprint,
  hexToBytes,
  readOpcodes,
  stripMetadata,
} from '#src/app/domain/bytecode.js';
import { findConstructorArgs } from '#src/app/domain/constructor-args.js';
import { disassemble } from '#src/app/domain/disassembly.js';
import { buildDiffRows, collapseDiffRows, countDiffRows } from '#src/app/domain/line-diff.js';
import {
  compareSlotLabels,
  createSlotIndex,
  listKeyCandidates,
} from '#src/app/domain/storage-layout.js';

/**
 * @import { Address, Contract, CreationData, Decompilation, DiffItem, DiffStats, Disassembly, Hex, Similarity, SlotLabel, StorageDump, StorageSlot } from '#src/app/domain/types.ts'
 * @import { ContractStore, CreationStore, DecompilationStore, Decompiler, DiffLines, DumpStorage, HashCode, ReadStorage } from '#src/app/types/core.ts'
 */

/**
 * @typedef {Object} ContractExplorerConfig
 * @property {number} maxStorageSlots  largest number of creation slots in a contract view, and
 *   of slots that a storage view reads one by one
 * @property {number} storagePageSize  slots in one page of the full storage
 * @property {number} diffContext      equal lines that a diff keeps on each side of a change
 */

/**
 * One slot of a storage view.
 * @typedef {Object} StorageRow
 * @property {SlotLabel} label
 * @property {Hex} value             value now
 * @property {Hex | null} atCreation value after the creation transaction; null if the creation
 *   did not write the slot, or the number of the slot is not known
 */

/**
 * The storage of a contract as the node has it now.
 * @typedef {Object} StorageView
 * @property {Contract} contract
 * @property {'dump' | 'slots' | 'none'} source `dump` — a page of the full storage; `slots` —
 *   only the slots that the creation wrote, because the node has no storage dump; `none` —
 *   the node gave nothing
 * @property {number | null} blockNumber  block of the dump, null for the other sources
 * @property {StorageRow[]} rows          state variables first
 * @property {Hex | null} nextKey         key of the next page of the dump, null on the last page
 * @property {boolean} hasCreationStorage the storage that the creation wrote is recorded
 */

/** @type {Hex} */
const ZERO_WORD = `0x${'0'.repeat(64)}`;

/**
 * What the tracker knows about the code and the creation of one recorded contract.
 * @typedef {Object} ContractView
 * @property {Contract} contract
 * @property {Hex | null} code                    null if the code of the contract is not stored
 * @property {Disassembly | null} disassembly     null without code
 * @property {string[]} selectors                 function selectors found in the code
 * @property {Decompilation | null} decompilation null without code
 * @property {CreationData | null} creation       null if the creation was not recorded
 * @property {Hex | null} constructorArgs         null if they are not known
 * @property {{ slots: StorageSlot[], total: number } | null} storage slots that the creation
 *   transaction wrote with their values after it, at most `maxStorageSlots` of `total`; null if
 *   the node did not trace it
 * @property {Contract | null} match              best match at creation, if it is still recorded
 */

/**
 * One line of a diff side.
 * @typedef {{ label: string, text: string }} DiffLine
 */

/**
 * The diff of two line lists, or the reason why there is none.
 * @typedef {{ ok: true, a: DiffLine[], b: DiffLine[], items: DiffItem[], stats: DiffStats } | { ok: false, reason: string }} DiffSection
 */

/**
 * The comparison of a contract with a base contract. The base is the first side of each diff:
 * a line that only the contract has is an added line.
 * @typedef {Object} DiffView
 * @property {Contract} contract
 * @property {Contract} base
 * @property {Similarity} similarity
 * @property {DiffSection} opcodes diff of the opcode lists; the PUSH data does not move a line
 * @property {DiffSection} source  diff of the decompiled sources
 */

/** @param {number} pc */
const formatPc = (pc) => pc.toString(16).padStart(4, '0');

/**
 * @param {Hex} code
 * @returns {{ lines: DiffLine[], names: string[] }} one line per opcode, and the opcode names
 */
const listOpcodeLines = (code) => {
  const { instructions } = disassemble(code);
  return {
    lines: instructions.map(({ pc, name, data }) => ({
      label: formatPc(pc),
      text: data ? `${name} ${data}` : name,
    })),
    names: instructions.map((it) => it.name),
  };
};

/**
 * @param {string} source
 * @returns {DiffLine[]} lines with their numbers from 1
 */
const listSourceLines = (source) =>
  source
    .trimEnd()
    .split('\n')
    .map((text, index) => ({ label: String(index + 1), text }));

/**
 * Builds the data of the contract pages: the code of a recorded contract in each form, what
 * was recorded at its creation, and the diff of two contracts.
 */
export class ContractExplorer {
  #store;
  #creationStore;
  #decompilationStore;
  #decompiler;
  #diffLines;
  #readStorage;
  #dumpStorage;
  #hash;
  #config;

  /**
   * @param {Object} param
   * @param {ContractStore} param.store
   * @param {CreationStore} param.creationStore
   * @param {DecompilationStore} param.decompilationStore
   * @param {Decompiler} param.decompiler
   * @param {DiffLines} param.diffLines
   * @param {ReadStorage} param.readStorage
   * @param {DumpStorage} param.dumpStorage
   * @param {HashCode} param.hash keccak256, for the slots of mapping entries
   * @param {ContractExplorerConfig} param.config
   */
  constructor({
    store,
    creationStore,
    decompilationStore,
    decompiler,
    diffLines,
    readStorage,
    dumpStorage,
    hash,
    config,
  }) {
    this.#store = store;
    this.#creationStore = creationStore;
    this.#decompilationStore = decompilationStore;
    this.#decompiler = decompiler;
    this.#diffLines = diffLines;
    this.#readStorage = readStorage;
    this.#dumpStorage = dumpStorage;
    this.#hash = hash;
    this.#config = config;
  }

  /**
   * Lists the kept contracts, the newest first.
   * @param {{ limit: number, offset: number }} page
   * @returns {{ contracts: Contract[], total: number }} `total` counts all the kept contracts
   */
  listContracts({ limit, offset }) {
    return {
      contracts: this.#store.listRecent({ limit, offset, keptOnly: true }),
      total: this.#store.count().kept,
    };
  }

  /**
   * @param {Address} address
   * @returns {Contract | undefined} undefined if the address is not recorded
   */
  getContract(address) {
    return this.#store.get(address);
  }

  /**
   * Builds the view of a recorded contract. Decompiles its code if no contract with this code
   * was viewed before. Does not ask the node.
   * @param {Address} address
   * @returns {Promise<ContractView | null>} null if the address is not recorded
   */
  async getContractView(address) {
    const contract = this.#store.get(address);
    if (!contract) return null;
    const code = this.#store.readCode(contract.codeHash) ?? null;
    const creation = this.#creationStore.get(address) ?? null;
    const hasRuntimeCode = code !== null && contract.codeKind === 'runtime';
    return {
      contract,
      code,
      disassembly: code && disassemble(code),
      selectors: code ? readOpcodes(stripMetadata(hexToBytes(code))).selectors : [],
      decompilation: code && (await this.#decompile(contract.codeHash, code)),
      creation,
      constructorArgs:
        creation && hasRuntimeCode ? findConstructorArgs(creation.initCode, code) : null,
      storage: creation?.storage
        ? {
            slots: creation.storage.slice(0, this.#config.maxStorageSlots),
            total: creation.storage.length,
          }
        : null,
      match: (contract.matchAddress && this.#store.get(contract.matchAddress)) || null,
    };
  }

  /**
   * Reads the storage of a recorded contract from the node and tells what each slot is.
   *
   * The node gives a slot by the hash of its number. The number of a state variable is found
   * by its hash; the key of a mapping entry is found among the addresses that the tracker knows
   * for the contract: the parties of its creation and the addresses in its constructor
   * arguments, code and storage.
   * @param {Address} address
   * @param {Hex | null} startKey hashed key that the page starts with, null for the first page
   * @returns {Promise<StorageView | null>} null if the address is not recorded
   */
  async getStorageView(address, startKey) {
    const contract = this.#store.get(address);
    if (!contract) return null;
    const creation = this.#creationStore.get(address);
    const creationSlots = creation?.storage ?? [];
    const dump = await this.#dumpStorage(address, startKey, this.#config.storagePageSize);
    const rows = dump
      ? this.#listDumpRows(contract, dump, creationSlots, startKey === null)
      : await this.#readCreationRows(contract, creationSlots);
    /** @type {StorageView['source']} */
    let source = 'none';
    if (dump) source = 'dump';
    else if (rows.length > 0) source = 'slots';
    return {
      contract,
      source,
      blockNumber: dump?.blockNumber ?? null,
      rows: rows.sort((a, b) => compareSlotLabels(a.label, b.label)),
      nextKey: dump?.nextKey ?? null,
      hasCreationStorage: Boolean(creation?.storage),
    };
  }

  /**
   * Compares the code of a contract with the code of a base contract.
   * @param {Address} address
   * @param {Address} baseAddress
   * @returns {Promise<{ok: true, view: DiffView} | {ok: false, reason: string}>} a failure if a
   *   contract is not recorded or its code is not stored
   */
  async getDiffView(address, baseAddress) {
    const side = this.#loadSide(address);
    if (!side.ok) return side;
    const baseSide = this.#loadSide(baseAddress);
    if (!baseSide.ok) return baseSide;

    return {
      ok: true,
      view: {
        contract: side.contract,
        base: baseSide.contract,
        similarity: compareFingerprints(
          createFingerprint(side.code, side.contract.codeHash),
          createFingerprint(baseSide.code, baseSide.contract.codeHash),
        ),
        opcodes: await this.#diffOpcodes(baseSide.code, side.code),
        source: await this.#diffSources(baseSide, side),
      },
    };
  }

  /**
   * @param {Address} address
   * @returns {{ok: true, contract: Contract, code: Hex} | {ok: false, reason: string}}
   */
  #loadSide(address) {
    const contract = this.#store.get(address);
    if (!contract) return { ok: false, reason: `${address} is not a recorded contract` };
    const code = this.#store.readCode(contract.codeHash);
    if (!code) return { ok: false, reason: `the code of ${address} is not stored` };
    return { ok: true, contract, code };
  }

  /**
   * Returns the cached result of the decompiler, or runs the decompiler and caches its result.
   * An error is cached too: the decompiler gives the same error for the same code.
   * @param {Hex} codeHash
   * @param {Hex} code
   * @returns {Promise<Decompilation>}
   */
  async #decompile(codeHash, code) {
    const cached = this.#decompilationStore.get(codeHash, this.#decompiler.name);
    if (cached) return cached;
    const decompilation = await this.#decompiler.decompile(code);
    this.#decompilationStore.save(codeHash, this.#decompiler.name, decompilation);
    return decompilation;
  }

  /**
   * @param {Contract} contract
   * @param {StorageSlot[]} creationSlots slots that the creation transaction wrote
   * @param {Hex[]} values storage values now: an address in a value can be a mapping key
   */
  #createSlotIndex(contract, creationSlots, values) {
    const code = this.#store.readCode(contract.codeHash);
    const initCode = this.#creationStore.get(contract.address)?.initCode;
    const hasArgs = code && initCode && contract.codeKind === 'runtime';
    return createSlotIndex({
      keys: listKeyCandidates({
        contract,
        constructorArgs: hasArgs ? findConstructorArgs(initCode, code) : null,
        instructions: code ? disassemble(code).instructions : [],
        values: [...values, ...creationSlots.map((it) => it.value)],
      }),
      knownSlots: creationSlots.map((it) => it.slot),
      hash: this.#hash,
    });
  }

  /**
   * @param {Contract} contract
   * @param {StorageDump} dump
   * @param {StorageSlot[]} creationSlots slots that the creation transaction wrote
   * @param {boolean} isFirstPage
   * @returns {StorageRow[]} the slots of the dump; a dump that is the full storage also gives
   *   the creation slots that it does not have: their value now is zero
   */
  #listDumpRows(contract, dump, creationSlots, isFirstPage) {
    const index = this.#createSlotIndex(
      contract,
      creationSlots,
      dump.entries.map((it) => it.value),
    );
    const atCreation = new Map(creationSlots.map(({ slot, value }) => [slot, value]));
    /** @type {StorageRow[]} */
    const rows = dump.entries.map(({ hashedKey, slot, value }) => {
      const label = index.labelHashedKey(hashedKey, slot);
      const before = label.kind === 'unknown' ? undefined : atCreation.get(label.slot);
      if (label.kind !== 'unknown') atCreation.delete(label.slot);
      return { label, value, atCreation: before ?? null };
    });
    const isFullStorage = isFirstPage && dump.nextKey === null;
    if (!isFullStorage) return rows;
    for (const [slot, value] of atCreation) {
      rows.push({ label: index.labelSlot(slot), value: ZERO_WORD, atCreation: value });
    }
    return rows;
  }

  /**
   * Reads the values now of the slots that the creation wrote, for a node without a storage dump.
   * @param {Contract} contract
   * @param {StorageSlot[]} creationSlots
   * @returns {Promise<StorageRow[]>} no rows if there are no slots or the node does not answer
   */
  async #readCreationRows(contract, creationSlots) {
    const slots = creationSlots.slice(0, this.#config.maxStorageSlots);
    if (slots.length === 0) return [];
    const values = await this.#readStorage(
      contract.address,
      slots.map((it) => it.slot),
    );
    if (!values) return [];
    const index = this.#createSlotIndex(contract, creationSlots, values);
    return slots.map(({ slot, value }, position) => ({
      label: index.labelSlot(slot),
      value: values[position],
      atCreation: value,
    }));
  }

  /**
   * Compares two codes by their opcode names. The PUSH data is not compared: a new jump target
   * or constant must not show the lines around it as other code.
   * @param {Hex} baseCode
   * @param {Hex} code
   * @returns {Promise<DiffSection>}
   */
  async #diffOpcodes(baseCode, code) {
    const a = listOpcodeLines(baseCode);
    const b = listOpcodeLines(code);
    const texts = [a, b].map(({ lines }) => lines.map((it) => it.text));
    return this.#diffSection(a, b, { a: texts[0], b: texts[1] });
  }

  /**
   * Compares the decompiled sources of two contracts by their lines without the indent.
   * @param {{contract: Contract, code: Hex}} baseSide
   * @param {{contract: Contract, code: Hex}} side
   * @returns {Promise<DiffSection>}
   */
  async #diffSources(baseSide, side) {
    /** @type {{ lines: DiffLine[], names: string[] }[]} */
    const sides = [];
    for (const { contract, code } of [baseSide, side]) {
      const { source, error } = await this.#decompile(contract.codeHash, code);
      if (source === null) {
        const reason = `the decompiler could not read ${contract.address}: ${error}`;
        return { ok: false, reason };
      }
      const lines = listSourceLines(source);
      sides.push({ lines, names: lines.map((it) => it.text.trim()) });
    }
    const [a, b] = sides;
    return this.#diffSection(a, b, { a: a.names, b: b.names });
  }

  /**
   * @param {{ lines: DiffLine[], names: string[] }} a side whose `names` the comparison reads
   * @param {{ lines: DiffLine[], names: string[] }} b
   * @param {{ a: string[], b: string[] }} texts equal lines with different texts are changed lines
   * @returns {Promise<DiffSection>}
   */
  async #diffSection(a, b, texts) {
    const ops = await this.#diffLines(a.names, b.names);
    if (!ops) return { ok: false, reason: 'the comparison took too long' };
    const rows = buildDiffRows(ops, texts.a, texts.b);
    return {
      ok: true,
      a: a.lines,
      b: b.lines,
      items: collapseDiffRows(rows, this.#config.diffContext),
      stats: countDiffRows(rows),
    };
  }
}
