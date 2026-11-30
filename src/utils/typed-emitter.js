import { EventEmitter } from 'node:events';

/**
 * EventEmitter, зеркалирующий каждое событие в wildcard-слушатель `'*'`.
 * Wildcard-слушатель получает имя события первым аргументом.
 *
 * Если у `'error'` нет своих подписчиков, но есть `'*'`, событие уходит только
 * в `'*'` и Node не выбрасывает unhandled error.
 */
class EnhancedEmitter extends EventEmitter {
  /**
   * @param {string | symbol} eventName
   * @param {...any} args
   * @returns {boolean}
   */
  emit(eventName, ...args) {
    if (eventName === 'error' && this.listenerCount('error') === 0 && this.listenerCount('*') > 0) {
      super.emit('*', eventName, ...args);
      return true;
    }
    const handled = super.emit(eventName, ...args);
    if (eventName === '*') return handled;
    const wildcardHandled = super.emit('*', eventName, ...args);
    return handled || wildcardHandled;
  }
}

/**
 * @template {Record<string, any[]>} Events
 * @typedef {{ [K in keyof Events & string]: [event: K, ...args: Events[K]] }[keyof Events & string]} WildcardArgs
 */

/**
 * @template {Record<string, any[]>} Events
 * @typedef {Events & { '*': WildcardArgs<Events> }} WithWildcard
 */

/**
 * Типизированная обёртка над EventEmitter с поддержкой wildcard `'*'`.
 * @template {Record<string, any[]>} Events
 */
export default class TypedEmitter {
  #emitter = new EnhancedEmitter();

  /** @type {Map<string, { watch: () => () => void, unwatch: (() => void) | null }>} */
  #watches = new Map();

  /**
   * Подписка на событие. Поддерживает wildcard `'*'` — получает `(event, ...args)`.
   * @template {keyof WithWildcard<Events> & string} T
   * @param {T} event
   * @param {(...args: WithWildcard<Events>[T]) => void} listener
   */
  on(event, listener) {
    this.#emitter.on(event, listener);
  }

  /**
   * @template {keyof WithWildcard<Events> & string} T
   * @param {T} event
   * @param {(...args: WithWildcard<Events>[T]) => void} listener
   */
  once(event, listener) {
    this.#emitter.once(event, listener);
  }

  /**
   * @template {keyof WithWildcard<Events> & string} T
   * @param {T} event
   * @param {(...args: WithWildcard<Events>[T]) => void} listener
   */
  off(event, listener) {
    this.#emitter.off(event, listener);
  }

  /**
   * @protected Может быть использован в наследниках, но не извне
   * @template {keyof Events & string} T
   * @param {T} event
   * @param {Events[T]} args
   */
  emit(event, ...args) {
    this.#emitter.emit(event, ...args);
  }

  /**
   * @template {keyof WithWildcard<Events> & string} T
   * @param {T} [event]
   */
  removeAllListeners(event) {
    // Node.js removeAllListeners ветвится по arguments.length, а не по значению аргумента
    if (event !== undefined) {
      this.#emitter.removeAllListeners(event);
    } else {
      this.#emitter.removeAllListeners();
    }
  }

  /**
   * @template {keyof WithWildcard<Events> & string} T
   * @param {T} event
   */
  listenerCount(event) {
    return this.#emitter.listenerCount(event);
  }

  /**
   * Держит источник события открытым, пока у события есть слушатели: `watch` вызывается с первым
   * слушателем, возвращённая им отписка — с уходом последнего, в том числе в `removeAllListeners()`.
   * @protected
   * @param {keyof Events & string} event
   * @param {() => () => void} watch
   */
  watchWhileListened(event, watch) {
    if (this.#watches.size === 0) {
      // newListener приходит до добавления слушателя, removeListener — после удаления
      this.#emitter.on('newListener', (/** @type {string} */ name) => {
        const entry = this.#watches.get(name);
        if (entry && this.#emitter.listenerCount(name) === 0) entry.unwatch = entry.watch();
      });

      this.#emitter.on('removeListener', (/** @type {string} */ name) => {
        const entry = this.#watches.get(name);
        if (!entry?.unwatch || this.#emitter.listenerCount(name) > 0) return;
        entry.unwatch();
        entry.unwatch = null;
      });
    }

    this.#watches.set(event, { watch, unwatch: null });
  }
}
