import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { disassemble } from '#src/app/domain/disassembly.js';

describe('disassemble', () => {
  it('reads each opcode with its offset and the data of PUSH', () => {
    const { instructions } = disassemble('0x6080604052005b');

    assert.deepEqual(instructions, [
      { pc: 0, name: 'PUSH1', data: '0x80' },
      { pc: 2, name: 'PUSH1', data: '0x40' },
      { pc: 4, name: 'MSTORE', data: '' },
      { pc: 5, name: 'STOP', data: '' },
      { pc: 6, name: 'JUMPDEST', data: '' },
    ]);
  });

  it('does not read the data of PUSH as opcodes', () => {
    // the data of PUSH2 holds the bytes of JUMPDEST and STOP
    const { instructions } = disassemble('0x615b0001');

    assert.deepEqual(instructions, [
      { pc: 0, name: 'PUSH2', data: '0x5b00' },
      { pc: 3, name: 'ADD', data: '' },
    ]);
  });

  it('keeps the data that is left if the code ends inside a PUSH', () => {
    const { instructions } = disassemble('0x63aabb');

    assert.deepEqual(instructions, [{ pc: 0, name: 'PUSH4', data: '0xaabb' }]);
  });

  it('names PUSH0 without data and a byte that is not an opcode by its value', () => {
    const { instructions } = disassemble('0x5f0cfe');

    assert.deepEqual(
      instructions.map((it) => it.name),
      ['PUSH0', 'UNKNOWN_0x0c', 'INVALID'],
    );
  });

  it('returns the compiler metadata apart from the instructions', () => {
    // a CBOR map of 4 bytes and its length in the last two bytes
    const { instructions, metadata } = disassemble('0x6001a16162000004');

    assert.deepEqual(instructions, [{ pc: 0, name: 'PUSH1', data: '0x01' }]);
    assert.equal(metadata, '0xa16162000004');
  });

  it('returns no metadata for a code without it', () => {
    assert.equal(disassemble('0x6001600201').metadata, null);
  });

  it('returns no instructions for an empty code', () => {
    assert.deepEqual(disassemble('0x'), { instructions: [], metadata: null });
  });
});
