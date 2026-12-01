import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import {
  AnalysisError,
  AnalysisRunner,
  createDecompiler,
  makeDiffLines,
} from '#src/infra/analysis/analysis-runner.js';
import { mockLogger } from '#test/_support/mocks/logger.js';

const TEST_WORKER_URL = new URL('../../../_support/workers/analysis-worker.js', import.meta.url);

/** Runtime code that returns 42 for any call. */
const RETURN_42_CODE = '0x602a60005260206000f3';

/** @type {AnalysisRunner[]} */
const runners = [];

/**
 * @param {Object} [param]
 * @param {number} [param.timeoutMs]
 * @param {URL} [param.workerUrl] not set: the real worker
 */
const createRunner = ({ timeoutMs = 10_000, workerUrl } = {}) => {
  const runner = new AnalysisRunner({ timeoutMs, logger: mockLogger, workerUrl });
  runners.push(runner);
  return runner;
};

/**
 * @param {unknown} error what the runner rejects with
 * @returns {Pick<AnalysisRunner, 'run'>}
 */
const createFailingRunner = (error) => ({
  run: async () => {
    throw error;
  },
});

afterEach(async () => {
  await Promise.all(runners.splice(0).map((runner) => runner.stop()));
});

describe('AnalysisRunner', () => {
  it('returns the result of a task', async () => {
    const runner = createRunner({ workerUrl: TEST_WORKER_URL });

    assert.deepEqual(await runner.run('echo', ['a', 1]), ['a', 1]);
  });

  it('rejects with the failure that the task reports', async () => {
    const runner = createRunner({ workerUrl: TEST_WORKER_URL });

    await assert.rejects(runner.run('fail', []), (err) => {
      assert.ok(err instanceof AnalysisError);
      assert.equal(err.message, 'the task failed');
      return true;
    });
  });

  it('rejects a task that takes longer than the timeout', async () => {
    const runner = createRunner({ timeoutMs: 50, workerUrl: TEST_WORKER_URL });

    await assert.rejects(runner.run('hang', []), (err) => {
      assert.ok(err instanceof AnalysisError);
      assert.match(err.message, /took longer than 50 ms/);
      return true;
    });
  });

  it('rejects a task whose worker crashes', async () => {
    const runner = createRunner({ workerUrl: TEST_WORKER_URL });

    await assert.rejects(runner.run('crash', []), AnalysisError);
  });

  it('runs the next task after a task that timed out', async () => {
    const runner = createRunner({ timeoutMs: 200, workerUrl: TEST_WORKER_URL });
    const hung = runner.run('hang', []);
    const next = runner.run('echo', ['next']);

    await assert.rejects(hung, AnalysisError);
    assert.deepEqual(await next, ['next']);
  });

  it('runs the next task after a crash of the worker', async () => {
    const runner = createRunner({ workerUrl: TEST_WORKER_URL });
    await assert.rejects(runner.run('crash', []), AnalysisError);

    assert.deepEqual(await runner.run('echo', [2]), [2]);
  });

  it('starts a new worker for a task after the worker of an earlier task stopped', async () => {
    const runner = createRunner({ timeoutMs: 500, workerUrl: TEST_WORKER_URL });
    await runner.run('echo', [1]);
    await runner.stop();

    assert.deepEqual(await runner.run('echo', [2]), [2]);
  });

  it('rejects the running task when the runner stops', async () => {
    const runner = createRunner({ workerUrl: TEST_WORKER_URL });
    const hung = runner.run('hang', []);
    // the task starts in the next turn of the event loop
    await setImmediate();

    await runner.stop();

    await assert.rejects(hung, AnalysisError);
  });
});

describe('createDecompiler', () => {
  it('returns the source of a code', async () => {
    const decompiler = createDecompiler(createRunner());

    const decompilation = await decompiler.decompile(RETURN_42_CODE);

    assert.equal(decompilation.error, null);
    assert.match(decompilation.source ?? '', /contract Contract \{/);
    assert.match(decompilation.source ?? '', /return 0x2a;/);
  });

  it('returns the error of the decompiler for a code that it cannot read', async () => {
    const decompiler = createDecompiler(createRunner());

    const decompilation = await decompiler.decompile('0x');

    assert.equal(decompilation.source, null);
    assert.match(decompilation.error ?? '', /cannot be empty/);
  });

  it('returns the failure of the analysis as the error', async () => {
    const decompiler = createDecompiler(createFailingRunner(new AnalysisError('took too long')));

    assert.deepEqual(await decompiler.decompile(RETURN_42_CODE), {
      source: null,
      error: 'took too long',
    });
  });

  it('does not catch an error that is not a failure of the analysis', async () => {
    const decompiler = createDecompiler(createFailingRunner(new TypeError('defect')));

    await assert.rejects(decompiler.decompile(RETURN_42_CODE), TypeError);
  });

  it('has the name of the decompiler with its version', () => {
    assert.match(createDecompiler(createRunner()).name, /^sevm@\d+\.\d+\.\d+/);
  });
});

describe('makeDiffLines', () => {
  it('returns the runs of equal, removed and added lines', async () => {
    const diffLines = makeDiffLines(createRunner());

    const ops = await diffLines(['a', 'b', 'c', 'd'], ['a', 'x', 'y', 'd']);

    assert.deepEqual(ops, [
      { kind: 'same', count: 1 },
      { kind: 'removed', count: 2 },
      { kind: 'added', count: 2 },
      { kind: 'same', count: 1 },
    ]);
  });

  it('returns one run for equal lists', async () => {
    const diffLines = makeDiffLines(createRunner());

    assert.deepEqual(await diffLines(['a', 'b'], ['a', 'b']), [{ kind: 'same', count: 2 }]);
  });

  it('returns null if the analysis fails', async () => {
    const diffLines = makeDiffLines(createFailingRunner(new AnalysisError('took too long')));

    assert.equal(await diffLines(['a'], ['b']), null);
  });
});
