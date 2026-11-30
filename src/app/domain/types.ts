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
