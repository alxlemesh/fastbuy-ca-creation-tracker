/* eslint-disable camelcase */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { SendQueue } from '#src/infra/telegram/send-queue.js';
import { createRecordingLogger } from '#test/_support/mocks/logger.js';

const INTERVAL_MS = 3000;

/** Отдаёт ход очереди: setImmediate настоящий, таймеры и Date — фейковые. */
const flush = () => setImmediate();

/** @param {number} ms */
const advance = async (ms) => {
  mock.timers.tick(ms);
  await flush();
};

/**
 * Записывает время начала каждого запроса.
 * @param {string[]} log
 * @param {string} name
 */
const record = (log, name) => async () => {
  log.push(`${name}@${Date.now()}`);
  return name;
};

/**
 * Ошибка 429 node-telegram-bot-api: только поля, которые читает очередь.
 * @param {number} retryAfter секунды
 */
const createRateLimitError = (retryAfter) =>
  Object.assign(new Error('429'), {
    response: { body: { error_code: 429, parameters: { retry_after: retryAfter } } },
  });

describe('SendQueue', () => {
  beforeEach(() => {
    mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
  });

  afterEach(() => {
    mock.timers.reset();
  });

  it('waits intervalMs between the end of one request and the start of the next', async () => {
    const queue = new SendQueue({ intervalMs: INTERVAL_MS, logger: createRecordingLogger() });
    /** @type {string[]} */
    const log = [];

    queue.send(record(log, 'a'));
    queue.send(record(log, 'b'));
    await flush();
    await advance(INTERVAL_MS - 1);
    assert.deepEqual(log, ['a@0']);

    await advance(1);
    assert.deepEqual(log, ['a@0', `b@${INTERVAL_MS}`]);
  });

  it('keeps one waiting request per key until that request starts', async () => {
    const queue = new SendQueue({ intervalMs: INTERVAL_MS, logger: createRecordingLogger() });
    /** @type {string[]} */
    const log = [];

    queue.send(record(log, 'busy'));
    const waiting = queue.send(record(log, 'a'), 'card');
    const duplicate = queue.send(record(log, 'b'), 'card');
    assert.equal(duplicate, waiting);

    await flush();
    await advance(INTERVAL_MS);
    queue.send(record(log, 'c'), 'card');
    await advance(INTERVAL_MS);

    assert.deepEqual(log, ['busy@0', `a@${INTERVAL_MS}`, `c@${2 * INTERVAL_MS}`]);
  });

  it('repeats a rate-limited request after retry_after before the next request', async () => {
    const logger = createRecordingLogger();
    const queue = new SendQueue({ intervalMs: INTERVAL_MS, logger });
    /** @type {string[]} */
    const log = [];
    let limited = true;

    const sent = queue.send(async () => {
      log.push(`a@${Date.now()}`);
      if (limited) {
        limited = false;
        throw createRateLimitError(10);
      }
      return 'a';
    });
    queue.send(record(log, 'b'));

    await flush();
    await advance(10_000);
    await advance(INTERVAL_MS);

    assert.equal(await sent, 'a');
    assert.deepEqual(log, ['a@0', 'a@10000', `b@${10_000 + INTERVAL_MS}`]);
    assert.equal(logger.find('Telegram rate limit, request paused').obj.retryAfter, 10);
  });

  it('rejects only the request that failed with another error', async () => {
    const queue = new SendQueue({ intervalMs: INTERVAL_MS, logger: createRecordingLogger() });
    /** @type {string[]} */
    const log = [];

    const failed = queue.send(async () => {
      throw new Error('message to edit not found');
    });
    const next = queue.send(record(log, 'b'));

    await assert.rejects(failed, /message to edit not found/);
    mock.timers.tick(INTERVAL_MS);
    assert.equal(await next, 'b');
    assert.deepEqual(log, [`b@${INTERVAL_MS}`]);
  });
});
