import { createHash } from 'node:crypto';

/**
 * @import { Address, Hex } from '#src/app/domain/types.ts'
 */

/** Opcodes below PUSH1: the generated code has no PUSH data. */
const OPCODE_LIMIT = 0x60;

/**
 * Creates a deterministic sequence of opcodes without PUSH. Different seeds give unrelated
 * codes.
 * @param {Object} [param]
 * @param {number} [param.seed]
 * @param {number} [param.length] bytes
 * @returns {Hex}
 */
export const createTestCode = ({ seed = 1, length = 2000 } = {}) => {
  const bytes = Buffer.alloc(length);
  let state = seed * 2_654_435_761;
  for (let i = 0; i < length; i++) {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    bytes[i] = (state >>> 16) % OPCODE_LIMIT;
  }
  return `0x${bytes.toString('hex')}`;
};

/**
 * Appends opcodes to a code: a new version of the same contract.
 * @param {Hex} code
 * @param {number} length bytes to add
 * @returns {Hex}
 */
export const extendTestCode = (code, length) =>
  `${code}${createTestCode({ seed: 99, length }).slice(2)}`;

/**
 * Test replacement of keccak256: a hash that is equal only for equal codes.
 * @param {Hex} code
 * @returns {Hex}
 */
export const hashTestCode = (code) => `0x${createHash('sha256').update(code).digest('hex')}`;

/**
 * @param {Address} implementation
 * @returns {Hex} EIP-1167 minimal proxy
 */
export const createTestProxyCode = (implementation) =>
  `0x363d3d373d3d3d363d73${implementation.slice(2)}5af43d82803e903d91602b57fd5bf3`;
