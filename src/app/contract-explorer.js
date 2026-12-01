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

/**
 * @import { Address, Contract, CreationData, Decompilation, DiffItem, DiffStats, Disassembly, Hex, Similarity, StorageSlot } from '#src/app/domain/types.ts'
 * @import { ContractStore, CreationStore, DecompilationStore, Decompiler, DiffLines, ReadStorage } from '#src/app/types/core.ts'
 */

/**
 * @typedef {Object} ContractExplorerConfig
 * @property {number} maxStorageSlots largest number of storage slots in one view
 * @property {number} diffContext     equal lines that a diff keeps on each side of a change
 */

/**
 * One storage slot of a contract view.
 * @typedef {Object} StorageSlotView
 * @property {Hex} slot
 * @property {Hex} atCreation   value after the creation transaction
 * @property {Hex | null} current value now; null if the node did not answer
 */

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
 * @property {{ slots: StorageSlotView[], total: number } | null} storage slots that the creation
 *   transaction wrote, at most `maxStorageSlots` of `total`; null if the node did not trace it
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
  #config;

  /**
   * @param {Object} param
   * @param {ContractStore} param.store
   * @param {CreationStore} param.creationStore
   * @param {DecompilationStore} param.decompilationStore
   * @param {Decompiler} param.decompiler
   * @param {DiffLines} param.diffLines
   * @param {ReadStorage} param.readStorage
   * @param {ContractExplorerConfig} param.config
   */
  constructor({
    store,
    creationStore,
    decompilationStore,
    decompiler,
    diffLines,
    readStorage,
    config,
  }) {
    this.#store = store;
    this.#creationStore = creationStore;
    this.#decompilationStore = decompilationStore;
    this.#decompiler = decompiler;
    this.#diffLines = diffLines;
    this.#readStorage = readStorage;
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
   * was viewed before.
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
      storage: creation?.storage ? await this.#viewStorage(address, creation.storage) : null,
      match: (contract.matchAddress && this.#store.get(contract.matchAddress)) || null,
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
   * @param {Address} address
   * @param {StorageSlot[]} storage slots that the creation transaction wrote
   * @returns {Promise<NonNullable<ContractView['storage']>>}
   */
  async #viewStorage(address, storage) {
    const shown = storage.slice(0, this.#config.maxStorageSlots);
    const current = await this.#readStorage(
      address,
      shown.map((it) => it.slot),
    );
    return {
      slots: shown.map(({ slot, value }, index) => ({
        slot,
        atCreation: value,
        current: current ? current[index] : null,
      })),
      total: storage.length,
    };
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
