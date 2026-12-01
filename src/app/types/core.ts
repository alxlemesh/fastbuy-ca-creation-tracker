import type {
  Address,
  BlockCreations,
  Contract,
  CreationData,
  Decompilation,
  DiffOp,
  Hex,
  StorageDump,
  TrackReason,
  WatchEntry,
} from '#src/app/domain/types.ts';
import type TypedEmitter from '#src/utils/typed-emitter.js';

export type Unsubscribe = () => void;

/** Which creations of a block the scanner returns. */
export type ScanScope =
  { kind: 'all' } | { kind: 'watched'; isWatched: (address: Address) => boolean };

/**
 * Reads the contract creations of one block. With the `watched` scope the result holds only
 * the creations of transactions that a watched address sent or received.
 * @throws if the node does not have the block or a request fails
 */
export interface ScanBlock {
  (blockNumber: number, scope: ScanScope): Promise<BlockCreations>;
}

export interface GetHeadBlock {
  (): Promise<number>;
}

/** Reads the current runtime code of an address. The result is `0x` if the address has no code. */
export interface ReadCode {
  (address: Address): Promise<Hex>;
}

/** Computes keccak256 of a code. */
export interface HashCode {
  (code: Hex): Hex;
}

export type WatchlistEvents = {
  Changed: [change: { action: 'add' | 'remove'; address: Address }];
};

export type Watchlist = TypedEmitter<WatchlistEvents> & {
  has(address: string): boolean;
  get(address: string): WatchEntry | undefined;
  list(): WatchEntry[];
};

/** Counters of the contracts of one deployer. */
export interface DeployerStats {
  count: number;
  /** Unix time of the latest creation, seconds; 0 if there are no contracts. */
  lastBlockTime: number;
}

export interface ContractCounts {
  /** All the recorded contracts. */
  total: number;
  /** Contracts with a reason: new code is compared with them. */
  kept: number;
}

export interface ContractStore {
  /** @returns false if the address is already recorded; the record does not change then */
  insert(contract: Contract, code: Hex | null): boolean;
  get(address: Address): Contract | undefined;
  readCode(codeHash: Hex): Hex | undefined;
  saveCode(codeHash: Hex, code: Hex): void;
  /** The kept contracts with their code: new code is compared with them. */
  listReferences(): { contract: Contract; code: Hex }[];
  /** Contracts that have the address as a transaction party, newest first. */
  listByParty(address: Address): Contract[];
  listRecent(options: {
    limit: number;
    offset?: number;
    party?: Address;
    keptOnly?: boolean;
  }): Contract[];
  /** Contracts recorded before `contract` that have the same opcode sequence. */
  countClones(skeletonHash: string, exceptAddress: Address): number;
  getDeployerStats(deployer: Address, exceptAddress: Address): DeployerStats;
  setReason(address: Address, reason: TrackReason): void;
  setLabel(address: Address, label: string): void;
  /** @returns false if the address is not recorded */
  delete(address: Address): boolean;
  /** Deletes the contracts that have the address as a transaction party. */
  deleteByParty(address: Address): number;
  count(): ContractCounts;
  /** Deletes the contracts that have no reason to stay and are older than `beforeBlockTime`. */
  prune(beforeBlockTime: number): number;
}

/** Persistent string values by key. */
export interface KeyValueStore {
  get(key: string): string | undefined;
  set(key: string, value: string): void;
}

/** What the node gives about a creation transaction; a part that it does not give is null. */
export type CreationState = Pick<CreationData, 'txInput' | 'storage'>;

/**
 * Reads the input of a creation transaction and the storage slots that it wrote to the new
 * contract. Does not throw if the node fails: the part that the node did not give is null.
 */
export interface ReadCreationState {
  (txHash: Hex, address: Address): Promise<CreationState>;
}

/**
 * Reads the current values of storage slots.
 * @returns the values in the order of the slots; null if the node did not answer
 */
export interface ReadStorage {
  (address: Address, slots: Hex[]): Promise<Hex[] | null>;
}

/**
 * Reads a page of the full storage of a contract at the latest block, in the order of the
 * hashed slot keys.
 * @param startKey hashed key that the page starts with, null for the first page
 * @returns null if the node has no storage dump or does not answer
 */
export interface DumpStorage {
  (address: Address, startKey: Hex | null, limit: number): Promise<StorageDump | null>;
}

export interface CreationStore {
  /** Saves the init code of a creation. Does not change a record that the address already has. */
  insert(address: Address, initCode: Hex): void;
  saveState(address: Address, state: CreationState): void;
  get(address: Address): CreationData | undefined;
}

export interface Decompiler {
  /** Name with the version. A cached result of another version is made again. */
  name: string;
  /** Does not throw for a code that the decompiler cannot read: the result holds the error. */
  decompile(code: Hex): Promise<Decompilation>;
}

/** Cached results of the decompiler by code hash, one result per code. */
export interface DecompilationStore {
  /** @returns undefined if the code has no result of this decompiler */
  get(codeHash: Hex, decompiler: string): Decompilation | undefined;
  save(codeHash: Hex, decompiler: string, decompilation: Decompilation): void;
}

/**
 * Compares two line lists.
 * @returns the runs of equal, removed and added lines; null if the comparison took too long
 */
export interface DiffLines {
  (a: string[], b: string[]): Promise<DiffOp[] | null>;
}
