import { compareFingerprints, createFingerprint } from '#src/app/domain/bytecode.js';
import TypedEmitter from '#src/utils/typed-emitter.js';

/**
 * @import { Fingerprint } from '#src/app/domain/bytecode.js'
 * @import { Address, BlockCreations, Contract, Hex, Match, RawCreation, TrackReason, WatchEntry, WatchRole } from '#src/app/domain/types.ts'
 * @import { ContractStore, DeployerStats, HashCode, ReadCode, Watchlist } from '#src/app/types/core.ts'
 * @import { Logger } from '#src/utils/logger.ts'
 * @import { TrackerSettings } from './tracker-settings.js'
 */

/**
 * The watched transaction party of a creation.
 * @typedef {{ entry: WatchEntry, role: WatchRole }} WatchHit
 */

/**
 * What the tracker knows about one contract.
 * @typedef {Object} ContractReport
 * @property {Contract} contract
 * @property {WatchHit | null} watch       null if no transaction party is on the watchlist
 * @property {Match[]} matches             reference codes, best match first
 * @property {number} cloneCount           other recorded contracts with the same opcode sequence
 * @property {DeployerStats} deployer      other recorded contracts of the transaction sender
 * @property {number} selectorCount        function selectors found in the code
 */

/**
 * @typedef {Object} CreationTrackerEvents
 * @property {[report: ContractReport, creation: RawCreation]} ContractDetected a contract that
 *   needs an alert, with its creation as the scan gave it
 */

/**
 * @typedef {Object} CreationTrackerConfig
 * @property {number} maxMatches    number of matches in a report
 * @property {number} minMatchScore lowest score of a match, 0..1; unrelated codes share a few percent
 * @property {number} minShingles   smallest code, in unique shingles, that can give a similarity alert
 */

/**
 * @typedef {Object} IndexEntry
 * @property {Fingerprint} fingerprint
 * @property {Contract[]} contracts kept contracts that have this code
 */

/**
 * Records contract creations and compares the code of each one with the kept contracts.
 *
 * A kept contract is a contract with a reason: a watched address is a party of its creation,
 * its code is similar to an earlier kept contract, or the operator added it. So a similar
 * contract of an unknown deployer joins the set that the next contracts are compared with.
 * The tracker holds the fingerprints of the kept contracts in memory.
 *
 * @extends {TypedEmitter<CreationTrackerEvents>}
 */
export class CreationTracker extends TypedEmitter {
  #store;
  #watchlist;
  #settings;
  #readCode;
  #hashCode;
  #config;
  #logger;
  /** @type {Map<Hex, IndexEntry>} reference codes by code hash */
  #index = new Map();
  /** @type {Promise<void>} the last adoption of the contracts of a new watched address */
  #adoption = Promise.resolve();

  /**
   * @param {Object} param
   * @param {ContractStore} param.store
   * @param {Watchlist} param.watchlist
   * @param {TrackerSettings} param.settings
   * @param {ReadCode} param.readCode
   * @param {HashCode} param.hashCode
   * @param {CreationTrackerConfig} param.config
   * @param {Logger} param.logger
   */
  constructor({ store, watchlist, settings, readCode, hashCode, config, logger }) {
    super();
    this.#store = store;
    this.#watchlist = watchlist;
    this.#settings = settings;
    this.#readCode = readCode;
    this.#hashCode = hashCode;
    this.#config = config;
    this.#logger = logger;
  }

  start() {
    this.#rebuildIndex();
    this.#watchlist.on('Changed', this.#handleWatchlistChanged);
  }

  stop() {
    this.#watchlist.off('Changed', this.#handleWatchlistChanged);
  }

  /** Number of different reference codes. */
  get referenceCodeCount() {
    return this.#index.size;
  }

  /**
   * Resolves when the contracts of the last added watched address are kept with their code.
   * @returns {Promise<void>}
   */
  whenAdopted() {
    return this.#adoption;
  }

  /**
   * Records the creations of one block. Skips an address that is already recorded, so a
   * second scan of the same block changes nothing.
   * @param {BlockCreations} scan
   * @returns {number} number of contracts that gave an alert
   */
  handleBlock = ({ blockNumber, blockTime, creations }) => {
    let detected = 0;

    for (const creation of creations) {
      if (this.#store.get(creation.address)) continue;
      const watch = this.#findWatch(creation);
      if (!watch && this.#settings.mode === 'watchlist') continue;

      const hasRuntime = creation.code !== '0x';
      const code = hasRuntime ? creation.code : creation.initCode;
      const fingerprint = createFingerprint(code, this.#hashCode(code));
      const matches = this.#findMatches(fingerprint, creation.address);
      /** @type {TrackReason | null} */
      let reason = null;
      if (watch) reason = 'watched';
      else if (this.#isSimilar(fingerprint, matches[0])) reason = 'similar';

      /** @type {Contract} */
      const contract = {
        address: creation.address,
        creator: creation.creator,
        txFrom: creation.txFrom,
        txTo: creation.txTo,
        txHash: creation.txHash,
        blockNumber,
        blockTime,
        kind: creation.kind,
        codeKind: hasRuntime ? 'runtime' : 'init',
        codeSize: fingerprint.size,
        codeHash: fingerprint.codeHash,
        skeletonHash: fingerprint.skeletonHash,
        proxyImpl: fingerprint.proxyImpl,
        reason,
        label: '',
        matchAddress: matches[0]?.contract.address ?? null,
        matchScore: matches[0]?.score ?? null,
      };
      this.#store.insert(contract, reason ? code : null);

      if (!reason) continue;
      // the report is built before the contract joins the index: it must not match itself
      const report = this.#createReport(contract, fingerprint, matches, watch);
      this.#addToIndex(contract, fingerprint);
      this.#logger.info(
        { address: contract.address, reason, txFrom: contract.txFrom, score: contract.matchScore },
        'Contract detected',
      );
      this.emit('ContractDetected', report, creation);
      detected++;
    }

    return detected;
  };

  /**
   * Builds the report of a contract. Reads the code from the chain if the store does not have
   * it; the contract is not recorded then.
   * @param {Address} address
   * @returns {Promise<ContractReport | null>} null if the address has no code
   */
  async inspect(address) {
    const loaded = await this.#loadContract(address);
    if (!loaded) return null;
    const { contract, fingerprint } = loaded;
    return this.#createReport(
      contract,
      fingerprint,
      this.#findMatches(fingerprint, address),
      contract.txFrom ? this.#findWatch(contract) : null,
    );
  }

  /**
   * Keeps a contract by the request of the operator, so new code is compared with it. Records
   * the contract with its current code if the store does not have it.
   * @param {Address} address
   * @param {string} [label] not set: a recorded contract keeps its label
   * @returns {Promise<{ok: true, contract: Contract} | {ok: false, reason: string}>}
   */
  async addContract(address, label = '') {
    const loaded = await this.#loadContract(address);
    if (!loaded) return { ok: false, reason: `${address} has no code` };
    const { code } = loaded;
    const stored = this.#store.get(address);
    if (stored && stored.codeHash !== loaded.contract.codeHash) {
      return { ok: false, reason: 'the recorded code of the contract is not its runtime code' };
    }
    /** @type {Contract} */
    const contract = {
      ...loaded.contract,
      reason: stored?.reason ?? 'manual',
      label: label || loaded.contract.label,
    };
    if (stored) {
      this.#store.saveCode(contract.codeHash, code);
      this.#store.setReason(address, /** @type {TrackReason} */ (contract.reason));
      this.#store.setLabel(address, contract.label);
    } else {
      this.#store.insert(contract, code);
    }
    this.#rebuildIndex();
    return { ok: true, contract };
  }

  /**
   * Deletes a contract from the store: new code is not compared with it any more.
   * @param {Address} address
   * @returns {{ok: true} | {ok: false, reason: string}}
   */
  removeContract(address) {
    if (!this.#store.delete(address)) return { ok: false, reason: 'contract is not recorded' };
    this.#rebuildIndex();
    return { ok: true };
  }

  /**
   * Deletes the contracts that have the address as a transaction party.
   * @param {Address} address
   * @returns {number} number of the deleted contracts
   */
  removeContractsOf(address) {
    const deleted = this.#store.deleteByParty(address);
    if (deleted > 0) this.#rebuildIndex();
    return deleted;
  }

  /**
   * @param {Contract} contract
   * @param {Fingerprint} fingerprint
   * @param {Match[]} matches
   * @param {WatchHit | null} watch
   * @returns {ContractReport}
   */
  #createReport(contract, fingerprint, matches, watch) {
    return {
      contract,
      watch,
      matches,
      cloneCount: this.#store.countClones(contract.skeletonHash, contract.address),
      deployer: contract.txFrom
        ? this.#store.getDeployerStats(contract.txFrom, contract.address)
        : { count: 0, lastBlockTime: 0 },
      selectorCount: fingerprint.selectors.length,
    };
  }

  /**
   * Returns the first watched party in the order: sender, creator, recipient.
   * @param {Pick<RawCreation, 'txFrom' | 'creator' | 'txTo'> | Contract} creation
   * @returns {WatchHit | null}
   */
  #findWatch({ txFrom, creator, txTo }) {
    /** @type {[WatchRole, string | null][]} */
    const parties = [
      ['deployer', txFrom],
      ['factory', creator],
      ['target', txTo],
    ];
    for (const [role, address] of parties) {
      const entry = address ? this.#watchlist.get(address) : undefined;
      if (entry) return { entry, role };
    }
    return null;
  }

  /**
   * A small code matches many unrelated small codes, so only a code of `minShingles` or more
   * gives a similarity alert. A minimal proxy of a reference implementation always gives it.
   * @param {Fingerprint} fingerprint
   * @param {Match | undefined} best
   */
  #isSimilar(fingerprint, best) {
    if (!best || best.score * 100 < this.#settings.threshold) return false;
    return (
      fingerprint.proxyImpl !== null || fingerprint.shingles.length >= this.#config.minShingles
    );
  }

  /**
   * Compares a fingerprint with each reference code.
   * @param {Fingerprint} fingerprint
   * @param {Address} exceptAddress contract that is not a match for itself
   * @returns {Match[]} at most `maxMatches` with `minMatchScore` or more, best first; newer
   *   contract first for equal scores
   */
  #findMatches(fingerprint, exceptAddress) {
    /** @type {Match[]} */
    const matches = [];
    for (const entry of this.#index.values()) {
      const others = entry.contracts.filter((it) => it.address !== exceptAddress);
      if (others.length === 0) continue;
      const similarity = compareFingerprints(fingerprint, entry.fingerprint);
      if (similarity.score < this.#config.minMatchScore) continue;
      const latest = others.reduce((a, b) => (b.blockNumber > a.blockNumber ? b : a));
      matches.push({ ...similarity, contract: latest, copies: others.length });
    }
    matches.sort((a, b) => b.score - a.score || b.contract.blockNumber - a.contract.blockNumber);
    return matches.slice(0, this.#config.maxMatches);
  }

  /**
   * Returns a contract with its code and fingerprint: from the store, or from the chain if the
   * store does not have the contract or its code.
   * @param {Address} address
   * @returns {Promise<{contract: Contract, code: Hex, fingerprint: Fingerprint} | null>}
   */
  async #loadContract(address) {
    const stored = this.#store.get(address);
    const storedCode = stored && this.#store.readCode(stored.codeHash);
    if (stored && storedCode) {
      const fingerprint = createFingerprint(storedCode, stored.codeHash);
      return { contract: stored, code: storedCode, fingerprint };
    }

    const code = await this.#readCode(address);
    if (code === '0x') return null;
    const fingerprint = createFingerprint(code, this.#hashCode(code));
    // the current code of a recorded contract can differ from the recorded hash only if the
    // record describes init code; the record stays the source of the creation data
    if (stored && stored.codeHash === fingerprint.codeHash) {
      return { contract: stored, code, fingerprint };
    }
    /** @type {Contract} */
    const contract = {
      address,
      creator: stored?.creator ?? '',
      txFrom: stored?.txFrom ?? '',
      txTo: stored?.txTo ?? null,
      txHash: stored?.txHash ?? '',
      blockNumber: stored?.blockNumber ?? 0,
      blockTime: stored?.blockTime ?? 0,
      kind: stored?.kind ?? 'manual',
      codeKind: 'runtime',
      codeSize: fingerprint.size,
      codeHash: fingerprint.codeHash,
      skeletonHash: fingerprint.skeletonHash,
      proxyImpl: fingerprint.proxyImpl,
      reason: stored?.reason ?? null,
      label: stored?.label ?? '',
      matchAddress: null,
      matchScore: null,
    };
    return { contract, code, fingerprint };
  }

  /**
   * @param {Contract} contract
   * @param {Fingerprint} fingerprint
   */
  #addToIndex(contract, fingerprint) {
    const entry = this.#index.get(fingerprint.codeHash);
    if (entry) entry.contracts.push(contract);
    else this.#index.set(fingerprint.codeHash, { fingerprint, contracts: [contract] });
  }

  #rebuildIndex() {
    this.#index.clear();
    for (const { contract, code } of this.#store.listReferences()) {
      const entry = this.#index.get(contract.codeHash);
      if (entry) {
        entry.contracts.push(contract);
      } else {
        const fingerprint = createFingerprint(code, contract.codeHash);
        this.#index.set(contract.codeHash, { fingerprint, contracts: [contract] });
      }
    }
    this.#logger.debug({ codes: this.#index.size }, 'Reference index rebuilt');
  }

  /**
   * The contracts of a removed address stay kept: only the report of its new contracts stops.
   * @param {{action: 'add' | 'remove', address: Address}} change
   */
  #handleWatchlistChanged = ({ action, address }) => {
    if (action === 'remove') return;
    // the reasons are set before the first read of the node: the contracts are kept at once
    const contracts = this.#store.listByParty(address);
    for (const contract of contracts) {
      if (!contract.reason) this.#store.setReason(contract.address, 'watched');
    }
    this.#adoption = this.#adoption.then(() => this.#readMissingCodes(contracts));
  };

  /**
   * Reads the code of the contracts that the mode `all` recorded without code. A contract
   * whose code cannot be read stays kept, but new code is not compared with it.
   * @param {Contract[]} contracts
   */
  async #readMissingCodes(contracts) {
    for (const contract of contracts) {
      if (contract.codeKind !== 'runtime' || this.#store.readCode(contract.codeHash)) continue;
      try {
        const code = await this.#readCode(contract.address);
        const isRecordedCode = this.#hashCode(code) === contract.codeHash;
        if (isRecordedCode) this.#store.saveCode(contract.codeHash, code);
      } catch (err) {
        this.#logger.warn({ err, address: contract.address }, 'Failed to read contract code');
      }
    }
    this.#rebuildIndex();
  }
}
