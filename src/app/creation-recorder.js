/**
 * @import { Address, Hex } from '#src/app/domain/types.ts'
 * @import { CreationStore, ReadCreationState } from '#src/app/types/core.ts'
 * @import TypedEmitter from '#src/utils/typed-emitter.js'
 * @import { CreationTrackerEvents } from './creation-tracker.js'
 */

/**
 * Saves what the contract pages show about a creation: the init code, the input of the
 * transaction and the storage slots that the transaction wrote.
 *
 * The record is made when the contract gives an alert, not when a page asks for it: a node
 * without an archive can trace only the latest blocks.
 */
export class CreationRecorder {
  #tracker;
  #store;
  #readCreationState;
  /** @type {Promise<void>} settles when the last detected creation is read */
  #reading = Promise.resolve();
  #isStopped = false;

  /**
   * @param {Object} param
   * @param {Pick<TypedEmitter<CreationTrackerEvents>, 'on' | 'off'>} param.tracker
   * @param {CreationStore} param.store
   * @param {ReadCreationState} param.readCreationState
   */
  constructor({ tracker, store, readCreationState }) {
    this.#tracker = tracker;
    this.#store = store;
    this.#readCreationState = readCreationState;
  }

  start() {
    this.#isStopped = false;
    this.#tracker.on('ContractDetected', this.#handleContractDetected);
  }

  /** Stops to record. An answer of the node that comes after the stop is not saved. */
  stop() {
    this.#isStopped = true;
    this.#tracker.off('ContractDetected', this.#handleContractDetected);
  }

  /**
   * Resolves when the creations that were detected before the call are recorded.
   * @returns {Promise<void>}
   */
  whenIdle() {
    return this.#reading;
  }

  /**
   * The init code is saved at once; the node is asked after it, one transaction at a time.
   * @type {(...args: CreationTrackerEvents['ContractDetected']) => void}
   */
  #handleContractDetected = ({ contract }, { initCode }) => {
    this.#store.insert(contract.address, initCode);
    if (!contract.txHash) return;
    const { txHash } = contract;
    this.#reading = this.#reading.then(() => this.#recordState(contract.address, txHash));
  };

  /**
   * @param {Address} address
   * @param {Hex} txHash
   */
  async #recordState(address, txHash) {
    if (this.#isStopped) return;
    const state = await this.#readCreationState(txHash, address);
    if (!this.#isStopped) this.#store.saveState(address, state);
  }
}
