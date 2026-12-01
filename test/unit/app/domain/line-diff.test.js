import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildDiffRows, collapseDiffRows, countDiffRows } from '#src/app/domain/line-diff.js';

/**
 * @import { DiffOp, DiffRow } from '#src/app/domain/types.ts'
 */

/**
 * @param {number} count
 * @returns {DiffRow[]} rows of equal lines from index 0
 */
const createSameRows = (count) =>
  Array.from({ length: count }, (_, index) => ({ kind: 'same', a: index, b: index }));

describe('buildDiffRows', () => {
  it('gives one row per line with the indexes of both sides', () => {
    /** @type {DiffOp[]} */
    const ops = [
      { kind: 'same', count: 1 },
      { kind: 'removed', count: 2 },
      { kind: 'added', count: 1 },
      { kind: 'same', count: 1 },
    ];

    const rows = buildDiffRows(ops, ['x', 'old1', 'old2', 'y'], ['x', 'new', 'y']);

    assert.deepEqual(rows, [
      { kind: 'same', a: 0, b: 0 },
      { kind: 'removed', a: 1, b: null },
      { kind: 'removed', a: 2, b: null },
      { kind: 'added', a: null, b: 1 },
      { kind: 'same', a: 3, b: 2 },
    ]);
  });

  it('marks a line of an equal run as changed if the texts of the two sides differ', () => {
    // the comparison ran on the opcode names; the lines hold the names with the PUSH data
    const rows = buildDiffRows(
      [{ kind: 'same', count: 2 }],
      ['PUSH1 0x01', 'ADD'],
      ['PUSH1 0x02', 'ADD'],
    );

    assert.deepEqual(rows, [
      { kind: 'changed', a: 0, b: 0 },
      { kind: 'same', a: 1, b: 1 },
    ]);
  });
});

describe('countDiffRows', () => {
  it('counts the rows of each kind', () => {
    /** @type {DiffRow[]} */
    const rows = [
      { kind: 'same', a: 0, b: 0 },
      { kind: 'changed', a: 1, b: 1 },
      { kind: 'removed', a: 2, b: null },
      { kind: 'added', a: null, b: 2 },
      { kind: 'added', a: null, b: 3 },
    ];

    assert.deepEqual(countDiffRows(rows), { same: 1, changed: 1, removed: 1, added: 2 });
  });
});

describe('collapseDiffRows', () => {
  it('replaces a long run of equal rows with a skip and keeps the context around a change', () => {
    /** @type {DiffRow[]} */
    const rows = [...createSameRows(10), { kind: 'added', a: null, b: 10 }];

    const items = collapseDiffRows(rows, 2);

    assert.deepEqual(items, [
      { kind: 'skip', count: 8 },
      { kind: 'same', a: 8, b: 8 },
      { kind: 'same', a: 9, b: 9 },
      { kind: 'added', a: null, b: 10 },
    ]);
  });

  it('keeps the context on both sides of a change', () => {
    /** @type {DiffRow[]} */
    const rows = [
      { kind: 'removed', a: 0, b: null },
      ...createSameRows(7),
      { kind: 'added', a: null, b: 7 },
    ];

    const kinds = collapseDiffRows(rows, 2).map((it) =>
      it.kind === 'skip' ? `skip ${it.count}` : it.kind,
    );

    assert.deepEqual(kinds, ['removed', 'same', 'same', 'skip 3', 'same', 'same', 'added']);
  });

  it('keeps a run of equal rows that is not longer than the context of its two sides', () => {
    /** @type {DiffRow[]} */
    const rows = [
      { kind: 'removed', a: 0, b: null },
      ...createSameRows(4),
      { kind: 'added', a: null, b: 4 },
    ];

    assert.equal(collapseDiffRows(rows, 2).length, 6);
  });

  it('gives one skip for rows without a change', () => {
    assert.deepEqual(collapseDiffRows(createSameRows(5), 2), [{ kind: 'skip', count: 5 }]);
  });

  it('keeps a changed row as a change', () => {
    /** @type {DiffRow[]} */
    const rows = [...createSameRows(5), { kind: 'changed', a: 5, b: 5 }];

    assert.deepEqual(collapseDiffRows(rows, 1), [
      { kind: 'skip', count: 4 },
      { kind: 'same', a: 4, b: 4 },
      { kind: 'changed', a: 5, b: 5 },
    ]);
  });
});
