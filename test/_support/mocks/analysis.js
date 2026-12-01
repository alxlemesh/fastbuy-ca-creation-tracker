import { diffArrays } from 'diff';

/**
 * @import { Decompilation, Hex } from '#src/app/domain/types.ts'
 * @import { Decompiler, DiffLines } from '#src/app/types/core.ts'
 */

/**
 * Line comparison without the worker thread.
 * @type {DiffLines}
 */
export const diffTestLines = async (a, b) =>
  diffArrays(a, b).map(({ added, removed, count }) => {
    if (added) return { kind: 'added', count };
    return { kind: removed ? 'removed' : 'same', count };
  });

/**
 * Creates a decompiler that returns a preset result by code and keeps the codes it got.
 * @param {Record<Hex, Decompilation>} [results] a code without a result gives `// <code>`
 * @returns {Decompiler & { calls: Hex[] }}
 */
export const createTestDecompiler = (results = {}) => {
  /** @type {Hex[]} */
  const calls = [];
  return {
    name: 'test@1',
    calls,
    decompile: async (code) => {
      calls.push(code);
      return results[code] ?? { source: `// ${code}`, error: null };
    },
  };
};
