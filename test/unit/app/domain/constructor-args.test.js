import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findConstructorArgs, splitWords } from '#src/app/domain/constructor-args.js';

const WORD = '00000000000000000000000000000000000000000000000000000000000003e8';
const CONSTRUCTOR = '608060405234801561001057600080fd5b50';
/** Runtime code with a CBOR metadata map of 4 bytes at the end. */
const RUNTIME = '6080604052600080fda16162000004';
/** Runtime code without metadata. */
const PLAIN_RUNTIME = '6080604052600080fd';

describe('findConstructorArgs', () => {
  it('returns the bytes of the init code after the runtime code', () => {
    const args = findConstructorArgs(`0x${CONSTRUCTOR}${RUNTIME}${WORD}`, `0x${RUNTIME}`);

    assert.equal(args, `0x${WORD}`);
  });

  it('returns 0x if the init code ends with the runtime code', () => {
    assert.equal(findConstructorArgs(`0x${CONSTRUCTOR}${RUNTIME}`, `0x${RUNTIME}`), '0x');
  });

  it('finds the arguments by the metadata if the runtime code has immutable values', () => {
    // the init code holds zeros in the place of an immutable value
    const deployed = `60aa${RUNTIME}`;
    const inInitCode = `6000${RUNTIME}`;

    const args = findConstructorArgs(`0x${CONSTRUCTOR}${inInitCode}${WORD}`, `0x${deployed}`);

    assert.equal(args, `0x${WORD}`);
  });

  it('finds the arguments of a code without metadata by the whole runtime code', () => {
    const args = findConstructorArgs(
      `0x${CONSTRUCTOR}${PLAIN_RUNTIME}${WORD}`,
      `0x${PLAIN_RUNTIME}`,
    );

    assert.equal(args, `0x${WORD}`);
  });

  it('uses the last place of the runtime code in the init code', () => {
    const args = findConstructorArgs(`0x${RUNTIME}${CONSTRUCTOR}${RUNTIME}${WORD}`, `0x${RUNTIME}`);

    assert.equal(args, `0x${WORD}`);
  });

  it('does not take a match that starts in the middle of a byte', () => {
    // the hex text `0aa0` holds `aa` at an odd position: it is not the byte 0xaa
    assert.equal(findConstructorArgs('0x0aa0', '0xaa'), null);
  });

  it('returns null if the init code does not hold the runtime code', () => {
    assert.equal(findConstructorArgs(`0x${CONSTRUCTOR}`, `0x${RUNTIME}`), null);
  });

  it('returns null for an empty runtime code', () => {
    assert.equal(findConstructorArgs(`0x${CONSTRUCTOR}`, '0x'), null);
  });
});

describe('splitWords', () => {
  it('splits the data into words of 32 bytes', () => {
    assert.deepEqual(splitWords(`0x${WORD}${WORD}`), [`0x${WORD}`, `0x${WORD}`]);
  });

  it('keeps the bytes after the last full word as a short word', () => {
    assert.deepEqual(splitWords(`0x${WORD}aabb`), [`0x${WORD}`, '0xaabb']);
  });

  it('returns no words for empty data', () => {
    assert.deepEqual(splitWords('0x'), []);
  });
});
