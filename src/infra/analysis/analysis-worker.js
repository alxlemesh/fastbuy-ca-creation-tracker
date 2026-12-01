import { parentPort } from 'node:worker_threads';
import { diffArrays } from 'diff';
import { Contract } from 'sevm';
// the import adds the known function and event names to `Contract.patchdb`
import 'sevm/4bytedb';

/**
 * @import { DiffOp, Hex } from '#src/app/domain/types.ts'
 */

/**
 * A task of the worker and the answer to it.
 * @typedef {{ task: 'decompile', args: [code: Hex] } | { task: 'diffLines', args: [a: string[], b: string[]] }} AnalysisRequest
 * @typedef {{ ok: true, result: unknown } | { ok: false, error: string }} AnalysisReply
 */

/**
 * Decompiles a code to Solidity-like source.
 * @param {Hex} code
 * @returns {AnalysisReply} a failure if the decompiler cannot read the code
 */
const decompile = (code) => {
  try {
    return { ok: true, result: new Contract(code).patchdb().solidify() };
  } catch (err) {
    return { ok: false, error: String(/** @type {any} */ (err)?.message ?? err) };
  }
};

/**
 * @param {string[]} a
 * @param {string[]} b
 * @returns {DiffOp[]}
 */
const diffLines = (a, b) =>
  diffArrays(a, b).map(({ added, removed, count }) => {
    /** @type {DiffOp['kind']} */
    let kind = 'same';
    if (added) kind = 'added';
    else if (removed) kind = 'removed';
    return { kind, count };
  });

parentPort?.on('message', (/** @type {AnalysisRequest} */ request) => {
  /** @type {AnalysisReply} */
  const reply =
    request.task === 'decompile'
      ? decompile(...request.args)
      : { ok: true, result: diffLines(...request.args) };
  parentPort?.postMessage(reply);
});
