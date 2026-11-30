import type { Hex } from '#src/app/domain/types.ts';

/** Transaction of `eth_getBlockByNumber` with full transactions; only the fields that the scan reads. */
export interface RawTransaction {
  hash: Hex;
  from: string;
  to: string | null;
  input: Hex;
}

export interface RawBlock {
  number: Hex;
  timestamp: Hex;
  transactions: RawTransaction[];
}

export interface RawReceipt {
  status: Hex;
  contractAddress: string | null;
}

/** Call frame of the geth `callTracer`. */
export interface CallFrame {
  type: string;
  from: string;
  /** Address of the new contract for CREATE and CREATE2; absent if the creation failed. */
  to?: string;
  /** Init code for CREATE and CREATE2. */
  input?: Hex;
  /** Runtime code for CREATE and CREATE2. */
  output?: Hex;
  /** Present if the frame failed: the node reverted all the changes of the frame. */
  error?: string;
  calls?: CallFrame[];
}

/** One item of `debug_traceBlockByNumber`. */
export interface TxTrace {
  txHash: Hex;
  result?: CallFrame;
  error?: string;
}
