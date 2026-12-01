/** Canonical address form in the project: lower case. */
export type Address = `0x${Lowercase<string>}`;

export type Hex = `0x${string}`;

/** How the contract got its address. */
export type CreationKind = 'direct' | 'create' | 'create2' | 'manual';

/**
 * Which code the fingerprint describes. `init` is the fallback for a contract that has no
 * runtime code after its creation transaction.
 */
export type CodeKind = 'runtime' | 'init';

/**
 * Why the tracker keeps a contract: `watched` — a watched address is a party of its creation;
 * `similar` — its code matched a kept contract; `manual` — the operator added it.
 */
export type TrackReason = 'watched' | 'similar' | 'manual';

/** Which creations the scanner collects and the tracker records. */
export type TrackerMode = 'watchlist' | 'all';

/** Which transaction party of a creation is on the watchlist. */
export type WatchRole = 'deployer' | 'factory' | 'target';

/** One contract creation as the chain reports it. */
export interface RawCreation {
  address: Address;
  /** Account that executed CREATE or CREATE2: the sender for a direct creation. */
  creator: Address;
  /** Sender of the transaction. */
  txFrom: Address;
  /** Recipient of the transaction, null for a direct creation. */
  txTo: Address | null;
  txHash: Hex;
  kind: CreationKind;
  /** Runtime code, `0x` if the contract has none. */
  code: Hex;
  initCode: Hex;
}

export interface BlockCreations {
  blockNumber: number;
  /** Unix time of the block, seconds. */
  blockTime: number;
  creations: RawCreation[];
  /**
   * The node could not trace the block, so the creations that contracts made are missing.
   * A node without an archive traces only the latest blocks.
   */
  isPartial: boolean;
}

/** One recorded contract. */
export interface Contract {
  address: Address;
  /** Empty string if unknown (a contract added by hand). */
  creator: Address | '';
  txFrom: Address | '';
  txTo: Address | null;
  txHash: Hex | '';
  blockNumber: number;
  blockTime: number;
  kind: CreationKind;
  codeKind: CodeKind;
  /** Code size in bytes. */
  codeSize: number;
  /** keccak256 of the code. */
  codeHash: Hex;
  /** Hash of the opcode sequence without PUSH data and without the compiler metadata. */
  skeletonHash: string;
  /** Implementation address if the code is an EIP-1167 minimal proxy. */
  proxyImpl: Address | null;
  /**
   * Why the tracker keeps the contract. A kept contract is compared with new code. Null for a
   * contract that the mode `all` recorded without an alert.
   */
  reason: TrackReason | null;
  /** Operator label of a contract added by hand. */
  label: string;
  /** Best reference match at the time of creation. */
  matchAddress: Address | null;
  matchScore: number | null;
}

export interface WatchEntry {
  address: Address;
  label: string;
  addedBy: string;
  /** Unix time, seconds. */
  addedAt: number;
}

/** Result of a comparison of two fingerprints. */
export interface Similarity {
  /** Share of common opcode shingles, 0..1. */
  score: number;
  /** The two codes are byte-identical. */
  identical: boolean;
  /** The opcode sequences are equal: only constants or metadata differ. */
  sameSkeleton: boolean;
  /** Function selectors found in both codes. */
  sharedSelectors: number;
  /** Function selectors found in at least one of the two codes. */
  totalSelectors: number;
}

/** A reference code with its similarity to the examined code. */
export interface Match extends Similarity {
  /** Latest reference contract that has this code. */
  contract: Contract;
  /** Number of reference contracts that have this code. */
  copies: number;
}

/** One opcode of a code with its place. */
export interface Instruction {
  /** Offset of the opcode in the code, bytes. */
  pc: number;
  /** Mnemonic, for example `PUSH1`. */
  name: string;
  /** Data of a PUSH with the `0x` prefix, empty string for the other opcodes. */
  data: string;
}

export interface Disassembly {
  instructions: Instruction[];
  /** Compiler metadata at the end of the code, null if the code has none. */
  metadata: Hex | null;
}

/** A run of lines of a comparison of two line lists. */
export interface DiffOp {
  kind: 'same' | 'removed' | 'added';
  /** Number of lines in the run. */
  count: number;
}

/**
 * One line of a diff. `changed` is a line that the comparison took as equal, but whose texts
 * differ: the same opcode with other PUSH data.
 */
export interface DiffRow {
  kind: 'same' | 'changed' | 'removed' | 'added';
  /** Index of the line in the first list, null for an added line. */
  a: number | null;
  /** Index of the line in the second list, null for a removed line. */
  b: number | null;
}

/** A diff row, or a run of equal rows that the diff does not show. */
export type DiffItem = DiffRow | { kind: 'skip'; count: number };

export interface DiffStats {
  same: number;
  changed: number;
  removed: number;
  added: number;
}

/** One storage slot with its value, both as 32-byte hex. */
export interface StorageSlot {
  slot: Hex;
  value: Hex;
}

/** What the tracker reads about a creation when the contract gives an alert. */
export interface CreationData {
  initCode: Hex;
  /** Input of the creation transaction, null if the node did not give it. */
  txInput: Hex | null;
  /** Slots that the creation transaction wrote, null if the node could not trace it. */
  storage: StorageSlot[] | null;
}

/** Result of a decompiler: the source, or the reason why there is none. */
export type Decompilation = { source: string; error: null } | { source: null; error: string };

/**
 * What a storage slot of a contract is.
 *
 * `variable` — a slot that is known by its number: a state variable if the number is small, an
 * entry of a mapping or of an array with an unknown key if the number is a hash;
 * `mapping` — the entry of the mapping at the slot `base` for the keys, one key per mapping level;
 * `array` — the element `index` of the data of a dynamic array or of a long string at `base`;
 * `named` — a slot with a standard meaning; `unknown` — a slot whose number is not known: the
 * node gives only the hash of the number.
 */
export type SlotLabel =
  | { kind: 'variable'; slot: Hex }
  | { kind: 'mapping'; slot: Hex; base: number; keys: Address[] }
  | { kind: 'array'; slot: Hex; base: number; index: number }
  | { kind: 'named'; slot: Hex; name: string }
  | { kind: 'unknown'; hashedKey: Hex };

/** One slot of a storage dump of the node. */
export interface StorageDumpEntry {
  /** Hash of the slot number: the key of the slot in the storage of the node. */
  hashedKey: Hex;
  /** Slot number, null if the node does not keep the numbers of the slots it hashed. */
  slot: Hex | null;
  value: Hex;
}

/** A page of the storage of a contract in the order of the hashed keys. */
export interface StorageDump {
  /** Block whose start state the dump shows. */
  blockNumber: number;
  entries: StorageDumpEntry[];
  /** Hashed key that the next page starts with, null if this page is the last one. */
  nextKey: Hex | null;
}
