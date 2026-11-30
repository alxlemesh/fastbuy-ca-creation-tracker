import TypedEmitter from '#src/utils/typed-emitter.js';

/**
 * @import { TrackerMode } from '#src/app/domain/types.ts'
 * @import { KeyValueStore } from '#src/app/types/core.ts'
 */

/**
 * @typedef {Object} TrackerSettingsValues
 * @property {TrackerMode} mode    which creations the tracker records
 * @property {number} threshold    lowest match in percent that gives a similarity alert, 1..100
 */

/**
 * @typedef {Object} TrackerSettingsEvents
 * @property {[values: TrackerSettingsValues]} Changed
 */

const KEY = 'tracker-settings';

/** @type {readonly TrackerMode[]} */
export const TRACKER_MODES = ['watchlist', 'all'];

/**
 * Settings that the operator changes at runtime. The store keeps them between starts.
 * @extends {TypedEmitter<TrackerSettingsEvents>}
 */
export class TrackerSettings extends TypedEmitter {
  #store;
  /** @type {TrackerSettingsValues} */
  #values;

  /**
   * @param {Object} param
   * @param {KeyValueStore} param.store
   * @param {TrackerSettingsValues} param.defaults values for the keys that the store does not have
   */
  constructor({ store, defaults }) {
    super();
    this.#store = store;
    // only the known keys are read: an earlier version saved more of them
    const saved = JSON.parse(store.get(KEY) ?? '{}');
    this.#values = {
      mode: saved.mode ?? defaults.mode,
      threshold: saved.threshold ?? defaults.threshold,
    };
  }

  get mode() {
    return this.#values.mode;
  }

  get threshold() {
    return this.#values.threshold;
  }

  /** @returns {TrackerSettingsValues} */
  get values() {
    return { ...this.#values };
  }

  /**
   * @param {string} mode
   * @returns {{ok: true} | {ok: false, reason: string}}
   */
  setMode(mode) {
    const known = TRACKER_MODES.find((it) => it === mode);
    if (!known) return { ok: false, reason: `mode must be one of: ${TRACKER_MODES.join(', ')}` };
    this.#update({ mode: known });
    return { ok: true };
  }

  /**
   * @param {number} threshold percent
   * @returns {{ok: true} | {ok: false, reason: string}}
   */
  setThreshold(threshold) {
    if (!Number.isFinite(threshold) || threshold < 1 || threshold > 100) {
      return { ok: false, reason: 'threshold must be a number from 1 to 100' };
    }
    this.#update({ threshold });
    return { ok: true };
  }

  /** @param {Partial<TrackerSettingsValues>} patch */
  #update(patch) {
    this.#values = { ...this.#values, ...patch };
    this.#store.set(KEY, JSON.stringify(this.#values));
    this.emit('Changed', this.values);
  }
}
