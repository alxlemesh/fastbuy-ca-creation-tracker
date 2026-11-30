import { createHash } from 'node:crypto';

/**
 * @import { Address, Hex, Similarity } from './types.ts'
 */

/**
 * Fingerprint of one contract code.
 * @typedef {Object} Fingerprint
 * @property {Hex} codeHash          identity of the exact bytes, set by the caller
 * @property {string} skeletonHash   hash of the opcode sequence without PUSH data
 * @property {Uint32Array} shingles  sorted unique hashes of opcode windows
 * @property {string[]} selectors    sorted unique function selectors
 * @property {Address | null} proxyImpl implementation of an EIP-1167 minimal proxy
 * @property {number} size           code size in bytes, with metadata
 */

/** Number of consecutive opcodes in one shingle. */
export const SHINGLE_SIZE = 5;

const PUSH1 = 0x60;
const PUSH4 = 0x63;
const PUSH32 = 0x7f;
const EQ = 0x14;

const PROXY_PREFIX = '363d3d373d3d3d363d73';
const PROXY_SUFFIX = '5af43d82803e903d91602b57fd5bf3';
const PROXY_HEX_LENGTH = PROXY_PREFIX.length + 40 + PROXY_SUFFIX.length;

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

/**
 * Converts a hex string to bytes.
 * @param {string} hex with or without the `0x` prefix
 * @returns {Uint8Array}
 */
export const hexToBytes = (hex) =>
  Uint8Array.from(Buffer.from(hex.startsWith('0x') ? hex.slice(2) : hex, 'hex'));

/**
 * Removes the CBOR metadata that the Solidity compiler appends to the code. The last two
 * bytes hold the metadata length; the metadata starts with a CBOR map header.
 * @param {Uint8Array} code
 * @returns {Uint8Array} the same array if the code has no metadata
 */
export const stripMetadata = (code) => {
  if (code.length < 4) return code;
  const metadataLength = (code[code.length - 2] << 8) | code[code.length - 1];
  const start = code.length - 2 - metadataLength;
  if (metadataLength < 2 || start < 0) return code;
  const isCborMap = code[start] >= 0xa1 && code[start] <= 0xb7;
  return isCborMap ? code.subarray(0, start) : code;
};

/**
 * Reads the implementation address of an EIP-1167 minimal proxy.
 * @param {string} hex code with the `0x` prefix
 * @returns {Address | null} null if the code is not a minimal proxy
 */
export const findProxyImplementation = (hex) => {
  const body = hex.slice(2).toLowerCase();
  if (body.length !== PROXY_HEX_LENGTH) return null;
  if (!body.startsWith(PROXY_PREFIX) || !body.endsWith(PROXY_SUFFIX)) return null;
  return /** @type {Address} */ (`0x${body.slice(PROXY_PREFIX.length, PROXY_PREFIX.length + 40)}`);
};

/**
 * Reads the code as opcodes: keeps each opcode byte and drops the data of PUSH opcodes.
 * A function selector is the data of a PUSH4 that an EQ follows.
 * @param {Uint8Array} code
 * @returns {{ opcodes: Uint8Array, selectors: string[] }}
 */
export const readOpcodes = (code) => {
  const opcodes = new Uint8Array(code.length);
  /** @type {Set<string>} */
  const selectors = new Set();
  let count = 0;
  for (let i = 0; i < code.length; i++) {
    const opcode = code[i];
    opcodes[count++] = opcode;
    if (opcode < PUSH1 || opcode > PUSH32) continue;
    const dataLength = opcode - PUSH1 + 1;
    if (opcode === PUSH4 && code[i + 5] === EQ) {
      selectors.add(Buffer.from(code.subarray(i + 1, i + 5)).toString('hex'));
    }
    i += dataLength;
  }
  return { opcodes: opcodes.subarray(0, count), selectors: [...selectors].sort() };
};

/**
 * Hashes each window of `SHINGLE_SIZE` opcodes with FNV-1a. A sequence shorter than the window
 * gives one hash of the whole sequence.
 * @param {Uint8Array} opcodes
 * @returns {Uint32Array} sorted unique hashes
 */
const hashShingles = (opcodes) => {
  if (opcodes.length === 0) return new Uint32Array(0);
  const size = Math.min(SHINGLE_SIZE, opcodes.length);
  const hashes = new Uint32Array(opcodes.length - size + 1);
  for (let i = 0; i < hashes.length; i++) {
    let hash = FNV_OFFSET;
    for (let j = 0; j < size; j++) hash = Math.imul(hash ^ opcodes[i + j], FNV_PRIME);
    hashes[i] = hash >>> 0;
  }
  hashes.sort();
  let unique = 0;
  for (let i = 0; i < hashes.length; i++) {
    if (i === 0 || hashes[i] !== hashes[i - 1]) hashes[unique++] = hashes[i];
  }
  return hashes.slice(0, unique);
};

/**
 * Creates the fingerprint of a contract code.
 * @param {Hex} code
 * @param {Hex} codeHash keccak256 of `code`
 * @returns {Fingerprint}
 */
export const createFingerprint = (code, codeHash) => {
  const bytes = hexToBytes(code);
  const { opcodes, selectors } = readOpcodes(stripMetadata(bytes));
  return {
    codeHash,
    skeletonHash: createHash('sha256').update(opcodes).digest('hex').slice(0, 32),
    shingles: hashShingles(opcodes),
    selectors,
    proxyImpl: findProxyImplementation(code),
    size: bytes.length,
  };
};

/**
 * Counts the values that two sorted unique arrays have in common.
 * @param {ArrayLike<number | string>} a
 * @param {ArrayLike<number | string>} b
 */
const countCommon = (a, b) => {
  let common = 0;
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) {
      common++;
      i++;
      j++;
    } else if (a[i] < b[j]) {
      i++;
    } else {
      j++;
    }
  }
  return common;
};

/**
 * Compares two fingerprints. The score is the Jaccard index of their shingle sets.
 *
 * Two minimal proxies have the same opcodes for any implementation, so their score is 1 only
 * if the implementation is the same and 0 if it is not.
 * @param {Fingerprint} a
 * @param {Fingerprint} b
 * @returns {Similarity}
 */
export const compareFingerprints = (a, b) => {
  const identical = a.codeHash === b.codeHash;
  const sharedSelectors = countCommon(a.selectors, b.selectors);
  const totalSelectors = a.selectors.length + b.selectors.length - sharedSelectors;

  if (a.proxyImpl && b.proxyImpl) {
    const sameImpl = a.proxyImpl === b.proxyImpl;
    return {
      score: sameImpl ? 1 : 0,
      identical,
      sameSkeleton: sameImpl,
      sharedSelectors,
      totalSelectors,
    };
  }

  const common = countCommon(a.shingles, b.shingles);
  const union = a.shingles.length + b.shingles.length - common;
  return {
    score: union === 0 ? 0 : common / union,
    identical,
    sameSkeleton: a.skeletonHash === b.skeletonHash,
    sharedSelectors,
    totalSelectors,
  };
};
