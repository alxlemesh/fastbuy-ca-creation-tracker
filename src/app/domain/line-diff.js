/**
 * @import { DiffItem, DiffOp, DiffRow, DiffStats } from './types.ts'
 */

/**
 * Builds the rows of a diff from the runs that a comparison of two line lists gave.
 *
 * The comparison can run on a part of each line: the opcode name without the PUSH data. So a
 * line of an equal run gets the kind `changed` if the full texts of its two sides differ.
 * @param {DiffOp[]} ops runs in the order of the lines
 * @param {string[]} aLines full lines of the first list
 * @param {string[]} bLines full lines of the second list
 * @returns {DiffRow[]}
 */
export const buildDiffRows = (ops, aLines, bLines) => {
  /** @type {DiffRow[]} */
  const rows = [];
  let a = 0;
  let b = 0;
  for (const { kind, count } of ops) {
    for (let index = 0; index < count; index++) {
      if (kind === 'removed') {
        rows.push({ kind, a: a++, b: null });
      } else if (kind === 'added') {
        rows.push({ kind, a: null, b: b++ });
      } else {
        rows.push({ kind: aLines[a] === bLines[b] ? 'same' : 'changed', a: a++, b: b++ });
      }
    }
  }
  return rows;
};

/**
 * @param {DiffRow[]} rows
 * @returns {DiffStats}
 */
export const countDiffRows = (rows) => {
  const stats = { same: 0, changed: 0, removed: 0, added: 0 };
  for (const { kind } of rows) stats[kind]++;
  return stats;
};

/**
 * Replaces the runs of equal rows with skips. The equal rows next to a row of another kind
 * stay: they show where the change is.
 * @param {DiffRow[]} rows
 * @param {number} context number of equal rows to keep on each side of a change
 * @returns {DiffItem[]}
 */
export const collapseDiffRows = (rows, context) => {
  const isKept = new Uint8Array(rows.length);
  rows.forEach(({ kind }, index) => {
    if (kind === 'same') return;
    const end = Math.min(rows.length - 1, index + context);
    for (let near = Math.max(0, index - context); near <= end; near++) isKept[near] = 1;
  });

  /** @type {DiffItem[]} */
  const items = [];
  let skipped = 0;
  rows.forEach((row, index) => {
    if (!isKept[index]) {
      skipped++;
      return;
    }
    if (skipped > 0) items.push({ kind: 'skip', count: skipped });
    skipped = 0;
    items.push(row);
  });
  if (skipped > 0) items.push({ kind: 'skip', count: skipped });
  return items;
};
