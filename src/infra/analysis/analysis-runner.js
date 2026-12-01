import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';

/**
 * @import { DiffOp } from '#src/app/domain/types.ts'
 * @import { Decompiler, DiffLines } from '#src/app/types/core.ts'
 * @import { Logger } from '#src/utils/logger.ts'
 * @import { AnalysisReply } from './analysis-worker.js'
 */

const WORKER_URL = new URL('./analysis-worker.js', import.meta.url);

/** Memory limit of the worker, MB: a code that needs more fails, the tracker does not. */
const WORKER_MEMORY_MB = 512;

/**
 * The analysis of one input failed: the task reported a failure, took longer than the timeout
 * or its worker died. The next task is not affected.
 */
export class AnalysisError extends Error {}

/**
 * Runs the decompiler and the line comparison in a worker thread, one task at a time.
 *
 * Both tasks work on code that anyone can deploy, and the time they take on it has no limit.
 * In the worker a slow task does not stop the block scan, and the runner can end it: a task
 * that takes longer than the timeout is stopped with its worker, and the next task starts a
 * new worker.
 */
export class AnalysisRunner {
  #timeoutMs;
  #logger;
  #workerUrl;
  /** @type {Worker | null} */
  #worker = null;
  /** @type {Promise<unknown>} settles when the last queued task ends */
  #last = Promise.resolve();

  /**
   * @param {Object} param
   * @param {number} param.timeoutMs longest time of one task
   * @param {Logger} param.logger
   * @param {URL} [param.workerUrl] module of the worker
   */
  constructor({ timeoutMs, logger, workerUrl = WORKER_URL }) {
    this.#timeoutMs = timeoutMs;
    this.#logger = logger;
    this.#workerUrl = workerUrl;
  }

  /**
   * Runs a task after the tasks that were given before it.
   * @param {string} task
   * @param {unknown[]} args
   * @returns {Promise<any>} result of the task
   * @throws {AnalysisError} if the task fails, takes longer than the timeout or its worker dies
   */
  run(task, args) {
    const result = this.#last.then(() => this.#runNow(task, args));
    this.#last = result.catch(() => {});
    return result;
  }

  /** Stops the worker. A running task rejects. */
  async stop() {
    await this.#worker?.terminate();
  }

  /** @returns {Worker} worker that leaves the runner when it stops, so the next task starts a new one */
  #startWorker() {
    const worker = new Worker(this.#workerUrl, {
      resourceLimits: { maxOldGenerationSizeMb: WORKER_MEMORY_MB },
    });
    worker.once('exit', () => {
      if (this.#worker === worker) this.#worker = null;
    });
    return worker;
  }

  /**
   * @param {string} task
   * @param {unknown[]} args
   * @returns {Promise<unknown>}
   */
  async #runNow(task, args) {
    const worker = (this.#worker ??= this.#startWorker());
    const waiting = new AbortController();
    const { signal } = waiting;
    /** @param {string} reason */
    const failWith = (reason) => () => {
      throw new Error(reason);
    };
    worker.ref();
    worker.postMessage({ task, args });

    /** @type {AnalysisReply} */
    let reply;
    try {
      reply = await Promise.race([
        // rejects with the error of the worker if the worker fails
        once(worker, 'message', { signal }).then(([message]) => message),
        once(worker, 'exit', { signal }).then(failWith('the analysis worker stopped')),
        sleep(this.#timeoutMs, undefined, { signal }).then(
          failWith(`the analysis took longer than ${this.#timeoutMs} ms`),
        ),
      ]);
    } catch (err) {
      const reason = String(/** @type {any} */ (err)?.message ?? err);
      // the exit of the worker comes later than the next task
      if (this.#worker === worker) this.#worker = null;
      worker.terminate();
      this.#logger.warn({ task, reason }, 'Analysis task failed');
      throw new AnalysisError(reason);
    } finally {
      waiting.abort();
      // an idle worker must not keep the process alive
      worker.unref();
    }
    if (!reply.ok) throw new AnalysisError(reply.error);
    return reply.result;
  }
}

/** @returns {string} version of the installed sevm package */
const readSevmVersion = () => {
  const packageUrl = new URL('../../package.json', import.meta.resolve('sevm'));
  return JSON.parse(readFileSync(packageUrl, 'utf8')).version;
};

/**
 * Creates the decompiler that runs sevm in the analysis worker.
 * @param {Pick<AnalysisRunner, 'run'>} runner
 * @returns {Decompiler}
 */
export const createDecompiler = (runner) => ({
  name: `sevm@${readSevmVersion()}`,

  decompile: async (code) => {
    try {
      return { source: await runner.run('decompile', [code]), error: null };
    } catch (err) {
      if (!(err instanceof AnalysisError)) throw err;
      return { source: null, error: err.message };
    }
  },
});

/**
 * Creates the line comparison that runs in the analysis worker.
 * @param {Pick<AnalysisRunner, 'run'>} runner
 * @returns {DiffLines}
 */
export const makeDiffLines = (runner) => async (a, b) => {
  try {
    return /** @type {DiffOp[]} */ (await runner.run('diffLines', [a, b]));
  } catch (err) {
    if (!(err instanceof AnalysisError)) throw err;
    return null;
  }
};
