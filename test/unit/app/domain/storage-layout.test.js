import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { keccak256 } from 'viem';
import {
  compareSlotLabels,
  createSlotIndex,
  isVariableSlot,
  listKeyCandidates,
  readWordAsAddress,
} from '#src/app/domain/storage-layout.js';
import { hashTestCode } from '#test/_support/factories/bytecode.js';
import { createTestContract } from '#test/_support/factories/creation.js';
import {
  CONTRACT_A,
  DEPLOYER,
  FACTORY,
  IMPLEMENTATION,
  OTHER_DEPLOYER,
} from '#test/_support/fixtures/addresses.js';

/**
 * @import { Address, Hex, SlotLabel } from '#src/app/domain/types.ts'
 */

/**
 * @param {number | bigint | string} value number, or hex text with the `0x` prefix
 * @returns {Hex} 32-byte word
 */
const toWord = (value) => `0x${BigInt(value).toString(16).padStart(64, '0')}`;

/**
 * @param {Hex[]} words
 * @returns {Hex} the words as one byte string
 */
const join = (...words) => /** @type {Hex} */ (`0x${words.map((it) => it.slice(2)).join('')}`);

const hash = hashTestCode;

/** Slot of `mapping[key]` at the base slot. */
const toMappingSlot = (/** @type {Address | Hex} */ key, /** @type {Hex} */ base) =>
  hash(join(toWord(key), base));

const DEAD = '0x000000000000000000000000000000000000dead';

describe('readWordAsAddress', () => {
  it('reads a word with 12 zero bytes and 20 bytes of an address', () => {
    assert.equal(readWordAsAddress(toWord(DEPLOYER)), DEPLOYER);
  });

  it('does not read a small number as an address', () => {
    assert.equal(readWordAsAddress(toWord(10n ** 27n)), null);
  });

  it('does not read a value that is longer than 20 bytes', () => {
    assert.equal(readWordAsAddress(`0x${'ab'.repeat(32)}`), null);
  });

  it('does not read a word shorter than 32 bytes', () => {
    assert.equal(readWordAsAddress(DEPLOYER), null);
  });
});

describe('listKeyCandidates', () => {
  it('lists the contract and the parties of its creation first', () => {
    const contract = createTestContract({
      txFrom: DEPLOYER,
      creator: FACTORY,
      txTo: FACTORY,
      proxyImpl: IMPLEMENTATION,
    });

    const keys = listKeyCandidates({
      contract,
      constructorArgs: null,
      instructions: [],
      values: [],
    });

    assert.deepEqual(keys.slice(0, 4), [DEPLOYER, FACTORY, CONTRACT_A, IMPLEMENTATION]);
  });

  it('adds the addresses of the constructor arguments, of the code and of the storage', () => {
    const inArgs = '0x1111111111111111111111111111111111111111';
    const inCode = '0x2222222222222222222222222222222222222222';
    const inStorage = '0x3333333333333333333333333333333333333333';

    const keys = listKeyCandidates({
      contract: createTestContract(),
      constructorArgs: join(toWord(1000), toWord(inArgs)),
      instructions: [
        { pc: 0, name: 'PUSH20', data: inCode },
        { pc: 21, name: 'PUSH4', data: '0xa9059cbb' },
      ],
      values: [toWord(18), toWord(inStorage)],
    });

    assert.ok(keys.includes(inArgs));
    assert.ok(keys.includes(inCode));
    assert.ok(keys.includes(inStorage));
    assert.equal(keys.length, new Set(keys).size);
  });

  it('adds the burn address', () => {
    const keys = listKeyCandidates({
      contract: createTestContract(),
      constructorArgs: null,
      instructions: [],
      values: [],
    });

    assert.ok(keys.includes(DEAD));
  });

  it('lists an address one time and in lower case', () => {
    const keys = listKeyCandidates({
      contract: createTestContract({ txFrom: DEPLOYER, creator: DEPLOYER }),
      constructorArgs: null,
      instructions: [{ pc: 0, name: 'PUSH20', data: DEPLOYER.toUpperCase().replace('0X', '0x') }],
      values: [toWord(DEPLOYER)],
    });

    assert.equal(keys.filter((it) => it === DEPLOYER).length, 1);
  });

  it('skips the empty parties of a contract added by hand', () => {
    const keys = listKeyCandidates({
      contract: createTestContract({ txFrom: '', creator: '', txTo: null }),
      constructorArgs: null,
      instructions: [],
      values: [],
    });

    assert.deepEqual(keys, [CONTRACT_A, DEAD]);
  });

  it('lists at most 64 addresses', () => {
    const values = Array.from({ length: 200 }, (_, index) => toWord((1n << 150n) + BigInt(index)));

    const keys = listKeyCandidates({
      contract: createTestContract(),
      constructorArgs: null,
      instructions: [],
      values,
    });

    assert.equal(keys.length, 64);
  });
});

describe('createSlotIndex', () => {
  const index = createSlotIndex({ keys: [DEPLOYER, OTHER_DEPLOYER], knownSlots: [], hash });

  describe('labelSlot', () => {
    it('labels a small slot as a variable', () => {
      assert.deepEqual(index.labelSlot(toWord(5)), { kind: 'variable', slot: toWord(5) });
    });

    it('labels the entry of a mapping by the address that is its key', () => {
      const slot = toMappingSlot(DEPLOYER, toWord(1));

      assert.deepEqual(index.labelSlot(slot), {
        kind: 'mapping',
        slot,
        base: 1,
        keys: [DEPLOYER],
      });
    });

    it('labels the entry of a mapping of mappings by its two keys', () => {
      const slot = toMappingSlot(OTHER_DEPLOYER, toMappingSlot(DEPLOYER, toWord(2)));

      assert.deepEqual(index.labelSlot(slot), {
        kind: 'mapping',
        slot,
        base: 2,
        keys: [DEPLOYER, OTHER_DEPLOYER],
      });
    });

    it('labels the data of a dynamic array or of a long string by its base slot and index', () => {
      const slot = toWord(BigInt(hash(toWord(7))) + 3n);

      assert.deepEqual(index.labelSlot(slot), { kind: 'array', slot, base: 7, index: 3 });
    });

    it('labels the EIP-1967 implementation slot by its name', () => {
      const slot = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';

      assert.deepEqual(index.labelSlot(slot), {
        kind: 'named',
        slot,
        name: 'EIP-1967 implementation',
      });
    });

    it('labels a mapping entry of an address that is not a candidate as a variable', () => {
      const slot = toMappingSlot(FACTORY, toWord(1));

      assert.deepEqual(index.labelSlot(slot), { kind: 'variable', slot });
    });
  });

  describe('labelHashedKey', () => {
    it('finds a small slot by the hash of its number', () => {
      assert.deepEqual(index.labelHashedKey(hash(toWord(3)), null), {
        kind: 'variable',
        slot: toWord(3),
      });
    });

    it('finds the entry of a mapping by the hash of its slot', () => {
      const slot = toMappingSlot(DEPLOYER, toWord(1));

      assert.equal(index.labelHashedKey(hash(slot), null).kind, 'mapping');
    });

    it('uses the slot that the node gives with the hashed key', () => {
      const slot = toMappingSlot(DEPLOYER, toWord(1));

      assert.deepEqual(index.labelHashedKey('0xffff', slot), {
        kind: 'mapping',
        slot,
        base: 1,
        keys: [DEPLOYER],
      });
    });

    it('finds a slot that is known from another source', () => {
      const slot = toMappingSlot(FACTORY, toWord(1));
      const withKnown = createSlotIndex({ keys: [DEPLOYER], knownSlots: [slot], hash });

      assert.deepEqual(withKnown.labelHashedKey(hash(slot), null), { kind: 'variable', slot });
    });

    it('gives the hashed key for a slot that it cannot find', () => {
      assert.deepEqual(index.labelHashedKey('0xabcd', null), {
        kind: 'unknown',
        hashedKey: '0xabcd',
      });
    });
  });

  it('computes the slot of a mapping entry as Solidity does', () => {
    // keccak256(key . base) for the key 1 at the base slot 0
    const slot = '0xada5013122d395ba3c54772283fb069b10426056ef8ca54750cb9bb552a59e7d';
    const key = '0x0000000000000000000000000000000000000001';
    const keccakIndex = createSlotIndex({ keys: [key], knownSlots: [], hash: keccak256 });

    assert.deepEqual(keccakIndex.labelSlot(slot), { kind: 'mapping', slot, base: 0, keys: [key] });
  });
});

describe('compareSlotLabels', () => {
  it('orders the variables by slot, then the named slots, the mappings, the arrays and the unknown', () => {
    /** @type {SlotLabel[]} */
    const labels = [
      { kind: 'unknown', hashedKey: '0xaa' },
      { kind: 'array', slot: toWord(900), base: 7, index: 1 },
      { kind: 'mapping', slot: toWord(800), base: 2, keys: [DEPLOYER] },
      { kind: 'variable', slot: toWord(1n << 200n) },
      { kind: 'named', slot: toWord(700), name: 'EIP-1967 admin' },
      { kind: 'mapping', slot: toWord(801), base: 1, keys: [DEPLOYER] },
      { kind: 'variable', slot: toWord(10) },
      { kind: 'variable', slot: toWord(2) },
    ];

    const sorted = labels.toSorted(compareSlotLabels).map((it) => {
      if (it.kind === 'mapping') return `mapping ${it.base}`;
      if (it.kind !== 'variable') return it.kind;
      return `variable ${BigInt(it.slot) < 100n ? Number(it.slot) : 'hashed'}`;
    });

    assert.deepEqual(sorted, [
      'variable 2',
      'variable 10',
      'named',
      'mapping 1',
      'mapping 2',
      'array',
      'variable hashed',
      'unknown',
    ]);
  });

  it('orders the elements of an array by index', () => {
    /** @type {SlotLabel[]} */
    const labels = [
      { kind: 'array', slot: toWord(901), base: 7, index: 1 },
      { kind: 'array', slot: toWord(900), base: 7, index: 0 },
    ];

    assert.deepEqual(
      labels.toSorted(compareSlotLabels).map((it) => it.kind === 'array' && it.index),
      [0, 1],
    );
  });
});

describe('isVariableSlot', () => {
  it('tells a slot number of a state variable from a hash', () => {
    assert.equal(isVariableSlot(toWord(63)), true);
    assert.equal(isVariableSlot(hash(toWord(1))), false);
  });
});
