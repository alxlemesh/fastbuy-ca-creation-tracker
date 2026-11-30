/**
 * @import { Logger } from '#src/utils/logger.ts'
 */

/** @param {number} ms */
const sleep = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * Возвращает паузу из ответа 429 Telegram, в секундах.
 * @param {unknown} err ошибка запроса node-telegram-bot-api
 * @returns {number | undefined} undefined — ошибка не 429
 */
const findRetryAfter = (err) => {
  const body = /** @type {any} */ (err)?.response?.body;
  return body?.error_code === 429 ? body.parameters?.retry_after : undefined;
};

/**
 * @typedef {Object} QueuedRequest
 * @property {() => Promise<any>} request
 * @property {string | undefined} key
 * @property {(value: any) => void} resolve
 * @property {(reason: any) => void} reject
 */

/**
 * Очередь запросов в один чат Telegram: запросы идут по одному, с паузой между ними.
 */
export class SendQueue {
  #intervalMs;
  #logger;
  /** @type {QueuedRequest[]} */
  #requests = [];
  /** @type {Map<string, Promise<any>>} промисы ждущих запросов по ключу */
  #waiting = new Map();
  #draining = false;

  /**
   * @param {Object} param
   * @param {number} param.intervalMs пауза между концом одного запроса и началом следующего
   * @param {Logger} param.logger
   */
  constructor({ intervalMs, logger }) {
    this.#intervalMs = intervalMs;
    this.#logger = logger;
  }

  /**
   * Ставит запрос в очередь. Запрос начинается не раньше `setImmediate`.
   * Если запрос с тем же `key` ещё не начался, новый не ставится: возвращается промис ждущего.
   * @template T
   * @param {() => Promise<T>} request
   * @param {string} [key] ключ освобождается в начале запроса
   * @returns {Promise<T>}
   */
  send(request, key) {
    const waiting = key === undefined ? undefined : this.#waiting.get(key);
    if (waiting) return waiting;

    const { promise, resolve, reject } = /** @type {PromiseWithResolvers<T>} */ (
      Promise.withResolvers()
    );
    this.#requests.push({ request, key, resolve, reject });
    if (key !== undefined) this.#waiting.set(key, promise);
    if (!this.#draining) {
      this.#draining = true;
      setImmediate(this.#drain);
    }
    return promise;
  }

  #drain = async () => {
    for (let next = this.#requests.shift(); next; next = this.#requests.shift()) {
      if (next.key !== undefined) this.#waiting.delete(next.key);
      await this.#run(next.request).then(next.resolve, next.reject);
      await sleep(this.#intervalMs);
    }
    this.#draining = false;
  };

  /**
   * Выполняет запрос. После 429 ждёт `retry_after` и повторяет запрос без ограничения числа
   * повторов. Другую ошибку бросает.
   * @param {() => Promise<any>} request
   */
  async #run(request) {
    for (;;) {
      try {
        return await request();
      } catch (err) {
        const retryAfter = findRetryAfter(err);
        if (retryAfter === undefined) throw err;
        this.#logger.warn({ retryAfter }, 'Telegram rate limit, request paused');
        await sleep(retryAfter * 1000);
      }
    }
  }
}
