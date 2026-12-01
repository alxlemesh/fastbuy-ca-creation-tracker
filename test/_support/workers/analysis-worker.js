import { parentPort } from 'node:worker_threads';

/**
 * Worker of the AnalysisRunner tests. The task name selects what the worker does: `echo`
 * answers with its arguments, `fail` answers with a task failure, `crash` throws, and any other
 * task gets no answer.
 */
parentPort?.on('message', (/** @type {{task: string, args: unknown[]}} */ { task, args }) => {
  if (task === 'echo') parentPort?.postMessage({ ok: true, result: args });
  if (task === 'fail') parentPort?.postMessage({ ok: false, error: 'the task failed' });
  if (task === 'crash') throw new Error('the worker crashed');
});
