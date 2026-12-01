/**
 * @import { Address, Contract, Hex, Instruction, SlotLabel } from './types.ts'
 */

/** Hex characters of one 32-byte word. */
const WORD_HEX_LENGTH = 64;

/** A value below this is a number: a real address has almost never 4 zero bytes first. */
const ADDRESS_MIN = 1n << 128n;
const ADDRESS_LIMIT = 1n << 160n;

/** A slot number below this is the number of a state variable, not a hash. */
const VARIABLE_SLOT_LIMIT = 1n << 64n;

/** Largest number of addresses that are tried as mapping keys. */
const MAX_KEYS = 64;
/** Addresses that are tried as the keys of a mapping of mappings: each pair costs two hashes. */
const MAX_NESTED_KEYS = 24;
/** Slots from 0 that are tried as the base slot of a mapping or of an array. */
const BASE_SLOTS = 20;
/** Elements of an array that are found by their slot. */
const ARRAY_ELEMENTS = 8;
/** Slots from 0 that are found by the hash of their number. */
const VARIABLE_SLOTS = 64;

/** Address that tokens send burned coins to. */
const BURN_ADDRESS = '0x000000000000000000000000000000000000dead';

/** @type {[slot: Hex, name: string][]} slots of the EIP-1967 proxy standard */
const NAMED_SLOTS = [
  ['0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc', 'EIP-1967 implementation'],
  ['0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103', 'EIP-1967 admin'],
  ['0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50', 'EIP-1967 beacon'],
];

/** Order of the label kinds in a storage list; a `variable` with a hashed slot goes after the arrays. */
const KIND_RANK = { variable: 0, named: 1, mapping: 2, array: 3, unknown: 5 };
const HASHED_VARIABLE_RANK = 4;

/**
 * @param {bigint | number | string} value number, or hex text with the `0x` prefix
 * @returns {Hex} 32-byte word
 */
const toWord = (value) => `0x${BigInt(value).toString(16).padStart(WORD_HEX_LENGTH, '0')}`;

/**
 * Reads a 32-byte word as an address. The word has no type, so the result is a guess: a value
 * of 17 to 20 bytes.
 * @param {string} word
 * @returns {Address | null} null if the word is shorter than 32 bytes or its value is not in
 *   the range of an address
 */
export const readWordAsAddress = (word) => {
  if (word.length !== WORD_HEX_LENGTH + 2) return null;
  const value = BigInt(word);
  if (value < ADDRESS_MIN || value >= ADDRESS_LIMIT) return null;
  return /** @type {Address} */ (`0x${word.slice(-40).toLowerCase()}`);
};

/**
 * Lists the addresses that can be the keys of the mappings of a contract. The node gives the
 * slot of a mapping entry but not its key, so the key is found by trying known addresses.
 * @param {Object} param
 * @param {Contract} param.contract
 * @param {Hex | null} param.constructorArgs
 * @param {Instruction[]} param.instructions opcodes of the contract: an address in the code is PUSH20 data
 * @param {Hex[]} param.values storage values of the contract
 * @returns {Address[]} at most 64 different addresses; the parties of the creation go first
 */
export const listKeyCandidates = ({ contract, constructorArgs, instructions, values }) => {
  const argWords = (constructorArgs ?? '0x').slice(2).match(/.{64}/g) ?? [];
  const found = [
    contract.txFrom,
    contract.creator,
    contract.txTo,
    contract.address,
    contract.proxyImpl,
    BURN_ADDRESS,
    ...argWords.map((word) => readWordAsAddress(`0x${word}`)),
    ...instructions.filter((it) => it.name === 'PUSH20').map((it) => it.data),
    ...values.map(readWordAsAddress),
  ];
  /** @type {Set<Address>} */
  const keys = new Set();
  for (const address of found) {
    if (address) keys.add(/** @type {Address} */ (address.toLowerCase()));
  }
  return [...keys].slice(0, MAX_KEYS);
};

/**
 * Creates the index that tells what a storage slot is.
 *
 * It computes the slots of the entries that the given keys have in a mapping at each of the
 * first base slots, of the entries of a mapping of mappings for the pairs of the first keys,
 * and of the first elements of an array at each base slot. With 64 keys this is about 26,000
 * hashes.
 * @param {Object} param
 * @param {Address[]} param.keys addresses to try as mapping keys
 * @param {Hex[]} param.knownSlots slot numbers known from another source: the node finds them
 *   by their hash
 * @param {(data: Hex) => Hex} param.hash keccak256
 */
export const createSlotIndex = ({ keys, knownSlots, hash }) => {
  /** @type {Map<Hex, SlotLabel>} */
  const labels = new Map(NAMED_SLOTS.map(([slot, name]) => [slot, { kind: 'named', slot, name }]));
  /**
   * The first label of a slot stays: a mapping of a lower base slot is tried first.
   * @param {SlotLabel & { slot: Hex }} label
   */
  const addLabel = (label) => {
    if (!labels.has(label.slot)) labels.set(label.slot, label);
  };
  /** @type {(key: Address, slot: Hex) => Hex} slot of `mapping[key]` for a mapping at the slot */
  const toEntrySlot = (key, slot) => hash(`${toWord(key)}${slot.slice(2)}`);

  const nestedKeys = keys.slice(0, MAX_NESTED_KEYS);
  for (let base = 0; base < BASE_SLOTS; base++) {
    const baseSlot = toWord(base);
    for (const key of keys) {
      const slot = toEntrySlot(key, baseSlot);
      addLabel({ kind: 'mapping', slot, base, keys: [key] });
      if (!nestedKeys.includes(key)) continue;
      for (const innerKey of nestedKeys) {
        const innerSlot = toEntrySlot(innerKey, slot);
        addLabel({ kind: 'mapping', slot: innerSlot, base, keys: [key, innerKey] });
      }
    }
    const dataStart = BigInt(hash(baseSlot));
    for (let index = 0; index < ARRAY_ELEMENTS; index++) {
      addLabel({ kind: 'array', slot: toWord(dataStart + BigInt(index)), base, index });
    }
  }

  /** @type {Map<string, Hex> | null} slot by its hash; built when a slot is first asked by hash */
  let slotsByHash = null;
  const buildSlotsByHash = () => {
    const slots = [
      ...Array.from({ length: VARIABLE_SLOTS }, (_, slot) => toWord(slot)),
      ...knownSlots,
      ...labels.keys(),
    ];
    return new Map(slots.map((slot) => [hash(slot), slot]));
  };

  /**
   * @param {Hex} slot slot number as a 32-byte word
   * @returns {SlotLabel}
   */
  const labelSlot = (slot) => labels.get(slot) ?? { kind: 'variable', slot };

  return {
    labelSlot,

    /**
     * @param {Hex} hashedKey hash of the slot number
     * @param {Hex | null} slot slot number if the node gives it
     * @returns {SlotLabel} `unknown` if the slot number is not given and is not found
     */
    labelHashedKey: (hashedKey, slot) => {
      if (slot) return labelSlot(slot);
      slotsByHash ??= buildSlotsByHash();
      const found = slotsByHash.get(hashedKey);
      return found ? labelSlot(found) : { kind: 'unknown', hashedKey };
    },
  };
};

/**
 * @param {SlotLabel} label
 * @returns {number} place of the kind of the label in a storage list
 */
const rankLabel = (label) =>
  label.kind === 'variable' && BigInt(label.slot) >= VARIABLE_SLOT_LIMIT
    ? HASHED_VARIABLE_RANK
    : KIND_RANK[label.kind];

/**
 * @param {SlotLabel} label
 * @returns {[bigint | number, bigint | number | string]} what orders the labels of one kind
 */
const toSortKey = (label) => {
  if (label.kind === 'mapping') return [label.base, label.keys.join()];
  if (label.kind === 'array') return [label.base, label.index];
  return [0, label.kind === 'unknown' ? label.hashedKey : BigInt(label.slot)];
};

/**
 * Compares two labels for a storage list: the state variables by slot number, then the named
 * slots, the mapping entries by base slot and key, the array elements, the slots with a hashed
 * number and the slots with an unknown number.
 * @param {SlotLabel} a
 * @param {SlotLabel} b
 * @returns {number}
 */
export const compareSlotLabels = (a, b) => {
  const rankDifference = rankLabel(a) - rankLabel(b);
  if (rankDifference !== 0) return rankDifference;
  const keyA = toSortKey(a);
  const keyB = toSortKey(b);
  for (let part = 0; part < keyA.length; part++) {
    if (keyA[part] < keyB[part]) return -1;
    if (keyA[part] > keyB[part]) return 1;
  }
  return 0;
};

/** @param {Hex} slot */
export const isVariableSlot = (slot) => BigInt(slot) < VARIABLE_SLOT_LIMIT;
