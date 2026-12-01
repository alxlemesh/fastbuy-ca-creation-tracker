import { hexToBytes, stripMetadata } from './bytecode.js';

/**
 * @import { Hex } from './types.ts'
 */

/** Hex characters of one 32-byte word. */
const WORD_HEX_LENGTH = 64;

/**
 * Reads the constructor arguments: the bytes of the init code after the runtime code.
 *
 * The runtime code in the init code has zeros in the place of the immutable values, so the
 * search uses only the compiler metadata of the runtime code if the code has it.
 * @param {Hex} initCode
 * @param {Hex} runtimeCode
 * @returns {Hex | null} `0x` if the contract has no arguments; null if the init code does not
 *   hold the runtime code, for example if a constructor builds the code at run time
 */
export const findConstructorArgs = (initCode, runtimeCode) => {
  const init = initCode.slice(2).toLowerCase();
  const runtime = runtimeCode.slice(2).toLowerCase();
  if (runtime.length === 0) return null;

  const bytes = hexToBytes(runtime);
  const metadataLength = bytes.length - stripMetadata(bytes).length;
  const needle = metadataLength > 0 ? runtime.slice(-metadataLength * 2) : runtime;
  let index = init.lastIndexOf(needle);
  // a match at an odd position starts in the middle of a byte
  while (index > 0 && index % 2 !== 0) index = init.lastIndexOf(needle, index - 1);
  return index < 0 ? null : `0x${init.slice(index + needle.length)}`;
};

/**
 * Splits data into words of 32 bytes.
 * @param {Hex} data
 * @returns {Hex[]} the last word is shorter if the data does not end at a word
 */
export const splitWords = (data) => {
  /** @type {Hex[]} */
  const words = [];
  for (let index = 2; index < data.length; index += WORD_HEX_LENGTH) {
    words.push(`0x${data.slice(index, index + WORD_HEX_LENGTH)}`);
  }
  return words;
};
