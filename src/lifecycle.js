/**
 * @import { Logger } from './utils/logger.ts'
 */

/**
 * @typedef {Object} LifecycleStep
 * @property {string} name
 * @property {() => unknown} stop
 */

/**
 * Координирует остановку зарегистрированных ресурсов в порядке их регистрации.
 * Идемпотентен: повторные вызовы stop() возвращают тот же promise.
 */
export class Lifecycle {
  #logger;
  /** @type {LifecycleStep[]} */
  #steps = [];
  /** @type {Promise<void> | null} */
  #stopping = null;

  /**
   * @param {Logger} logger
   */
  constructor(logger) {
    this.#logger = logger;
  }

  /**
   * @param {LifecycleStep} step
   */
  register(step) {
    this.#steps.push(step);
  }

  /**
   * @param {string} reason
   * @returns {Promise<void>}
   */
  stop(reason) {
    if (this.#stopping) return this.#stopping;
    this.#stopping = this.#runStop(reason);
    return this.#stopping;
  }

  /**
   * @param {string} reason
   */
  async #runStop(reason) {
    this.#logger.info({ reason }, 'Lifecycle stop requested');
    for (const { name, stop } of this.#steps) {
      try {
        await stop();
        this.#logger.info({ step: name }, 'Lifecycle step stopped');
      } catch (err) {
        this.#logger.error({ err, step: name }, 'Lifecycle step failed');
      }
    }
    this.#logger.info('Lifecycle stopped');
  }
}
