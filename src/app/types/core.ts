import type {
  Address,
  BlockCreations,
  Contract,
  Hex,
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
