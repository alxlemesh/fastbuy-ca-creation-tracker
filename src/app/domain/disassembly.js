import { hexToBytes, stripMetadata } from './bytecode.js';

/**
 * @import { Disassembly, Hex, Instruction } from './types.ts'
 */

const PUSH0 = 0x5f;
const PUSH1 = 0x60;
const PUSH32 = 0x7f;

/**
 * Names of the opcodes that have no number in the name, by the first opcode of a row.
 * @type {Record<number, string[]>}
 */
const NAME_ROWS = {
  0x00: 'STOP ADD MUL SUB DIV SDIV MOD SMOD ADDMOD MULMOD EXP SIGNEXTEND'.split(' '),
  0x10: 'LT GT SLT SGT EQ ISZERO AND OR XOR NOT BYTE SHL SHR SAR'.split(' '),
  0x20: ['KECCAK256'],
  0x30: (
    'ADDRESS BALANCE ORIGIN CALLER CALLVALUE CALLDATALOAD CALLDATASIZE CALLDATACOPY CODESIZE ' +
    'CODECOPY GASPRICE EXTCODESIZE EXTCODECOPY RETURNDATASIZE RETURNDATACOPY EXTCODEHASH'
  ).split(' '),
  0x40: (
    'BLOCKHASH COINBASE TIMESTAMP NUMBER PREVRANDAO GASLIMIT CHAINID SELFBALANCE BASEFEE ' +
    'BLOBHASH BLOBBASEFEE'
  ).split(' '),
  0x50: (
    'POP MLOAD MSTORE MSTORE8 SLOAD SSTORE JUMP JUMPI PC MSIZE GAS JUMPDEST TLOAD TSTORE ' +
    'MCOPY PUSH0'
  ).split(' '),
  0xf0: 'CREATE CALL CALLCODE RETURN DELEGATECALL CREATE2'.split(' '),
  0xfa: ['STATICCALL'],
  0xfd: ['REVERT', 'INVALID', 'SELFDESTRUCT'],
};

/** Opcodes with a number in the name: first opcode, number of opcodes, name. */
const NUMBERED_ROWS = /** @type {const} */ ([
  [PUSH1, 32, 'PUSH', 1],
  [0x80, 16, 'DUP', 1],
  [0x90, 16, 'SWAP', 1],
  [0xa0, 5, 'LOG', 0],
]);

/** @returns {string[]} name of each of the 256 byte values */
const createNames = () => {
  const names = Array.from(
    { length: 256 },
    (_, opcode) => `UNKNOWN_0x${opcode.toString(16).padStart(2, '0')}`,
  );
  for (const [first, row] of Object.entries(NAME_ROWS)) {
    row.forEach((name, index) => (names[Number(first) + index] = name));
  }
  for (const [first, count, name, firstNumber] of NUMBERED_ROWS) {
    for (let index = 0; index < count; index++) names[first + index] = name + (firstNumber + index);
  }
  return names;
};

const NAMES = createNames();

/** @param {Uint8Array} bytes */
const toHex = (bytes) => Buffer.from(bytes).toString('hex');

/**
 * Reads a code as a list of opcodes. The compiler metadata at the end of the code is data, not
 * opcodes, so the result holds it apart.
 * @param {Hex} code
 * @returns {Disassembly}
 */
export const disassemble = (code) => {
  const bytes = hexToBytes(code);
  const body = stripMetadata(bytes);
  /** @type {Instruction[]} */
  const instructions = [];
  for (let pc = 0; pc < body.length; pc++) {
    const opcode = body[pc];
    const dataLength = opcode >= PUSH1 && opcode <= PUSH32 ? opcode - PUSH0 : 0;
    const data = dataLength > 0 ? `0x${toHex(body.subarray(pc + 1, pc + 1 + dataLength))}` : '';
    instructions.push({ pc, name: NAMES[opcode], data });
    pc += dataLength;
  }
  return {
    instructions,
    metadata: body.length < bytes.length ? `0x${toHex(bytes.subarray(body.length))}` : null,
  };
};
