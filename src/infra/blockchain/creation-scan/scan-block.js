import { toAddress } from '#src/utils/to-address.js';

/**
 * @import { PublicClient } from 'viem'
 * @import { Address, BlockCreations, CreationKind, Hex, RawCreation } from '#src/app/domain/types.ts'
 * @import { ScanBlock, ScanScope } from '#src/app/types/core.ts'
 * @import { CallFrame, RawBlock, RawReceipt, RawTransaction, TxTrace } from './types.ts'
 */

/**
 * Sends a JSON-RPC request. The `debug` methods are not in the typed method list of viem.
 * @typedef {(method: string, params: unknown[]) => Promise<any>} RpcRequest
 */

const TRACER = { tracer: 'callTracer', timeout: '20s' };

/** Error texts of a node that has the block but not the state to execute it again. */
const STATE_MISSING_RE = /historical state|missing trie node|state (is )?not available|pruned/i;

/** @param {number} blockNumber */
const toBlockTag = (blockNumber) => `0x${blockNumber.toString(16)}`;

/**
 * Tells if a trace failed because the node deleted the state of the block. A node without
 * an archive keeps the state of the latest blocks only.
 * @param {any} err
 */
const isStateMissing = (err) => STATE_MISSING_RE.test(String(err?.details ?? err?.message ?? err));

/** Failed traces of one block after which the scan reads the block without a trace. */
const TRACE_ATTEMPTS = 3;

/**
 * Tells if the node answered the request with a JSON-RPC error. A transport failure — no
 * connection, a timeout, an HTTP error status — has no JSON-RPC error code.
 * @param {any} err
 */
const isNodeAnswer = (err) => typeof err?.code === 'number';

/**
 * @param {Pick<PublicClient, 'request'>} client
 * @returns {RpcRequest}
 */
const makeRequest = (client) => (method, params) =>
  client.request(/** @type {any} */ ({ method, params }));

/**
 * Collects the successful creations of a call frame and of its inner frames. A frame with an
 * error is skipped with all its inner frames: the node reverted their creations.
 * @param {CallFrame} frame
 * @param {Pick<RawCreation, 'txHash' | 'txFrom' | 'txTo'>} tx
 * @param {RawCreation[]} creations collected creations are added to this list
 * @param {boolean} [isTop] the frame is the transaction itself
 */
export const collectCreations = (frame, tx, creations, isTop = true) => {
  if (frame.error) return;
  if ((frame.type === 'CREATE' || frame.type === 'CREATE2') && frame.to) {
    /** @type {CreationKind} */
    let kind = frame.type === 'CREATE' ? 'create' : 'create2';
    if (isTop) kind = 'direct';
    creations.push({
      ...tx,
      address: toAddress(frame.to),
      creator: toAddress(frame.from),
      kind,
      code: frame.output ?? '0x',
      initCode: frame.input ?? '0x',
    });
  }
  for (const inner of frame.calls ?? []) collectCreations(inner, tx, creations, false);
};

/**
 * Collects the creations of one traced transaction.
 * @param {CallFrame} frame top frame of the transaction
 * @param {Hex} txHash
 * @returns {RawCreation[]}
 */
const collectTxCreations = (frame, txHash) => {
  /** @type {RawCreation[]} */
  const creations = [];
  const isDirect = frame.type === 'CREATE' || frame.type === 'CREATE2';
  const tx = {
    txHash,
    txFrom: toAddress(frame.from),
    txTo: isDirect || !frame.to ? null : toAddress(frame.to),
  };
  collectCreations(frame, tx, creations);
  return creations;
};

/**
 * Checks that the node has `debug_traceBlockByNumber` with the call tracer.
 * @param {Pick<PublicClient, 'request'>} client
 * @returns {Promise<{supported: true} | {supported: false, reason: string}>}
 */
export const detectTraceSupport = async (client) => {
  try {
    const traces = await makeRequest(client)('debug_traceBlockByNumber', ['latest', TRACER]);
    if (Array.isArray(traces)) return { supported: true };
    return { supported: false, reason: 'unexpected trace result' };
  } catch (err) {
    const { shortMessage, details, message } = /** @type {any} */ (err);
    return { supported: false, reason: String(details ?? shortMessage ?? message) };
  }
};

/**
 * Creates the block scan.
 *
 * With `trace` the scan sees each creation: the direct ones and the ones that a contract
 * makes with CREATE or CREATE2. Without `trace` the scan sees only the direct creations,
 * because a node gives the inner creations only in a trace.
 *
 * The `watched` scope reads the block and traces only the transactions that a watched
 * address sent or received. The `all` scope with `trace` traces the full block.
 *
 * A node without an archive cannot trace an old block, and a node can fail to trace one
 * block each time. The scan of such a block returns the direct creations with
 * `isPartial: true`, so the caller does not stall on it: at once if the node has no state
 * of the block, and on the failure number `TRACE_ATTEMPTS` for any other error answer of the
 * node. A transport failure always throws.
 *
 * @param {Object} param
 * @param {Pick<PublicClient, 'request'>} param.client
 * @param {boolean} param.trace the node has the `debug` trace methods and the scan can use them
 * @returns {ScanBlock}
 */
export const makeScanBlock = ({ client, trace }) => {
  const request = makeRequest(client);

  /**
   * @param {number} blockNumber
   * @param {boolean} withTransactions
   * @returns {Promise<RawBlock>}
   */
  const readBlock = async (blockNumber, withTransactions) => {
    const block = await request('eth_getBlockByNumber', [
      toBlockTag(blockNumber),
      withTransactions,
    ]);
    if (!block) throw new Error(`Block ${blockNumber} is not available`);
    return block;
  };

  /**
   * Reads the runtime code at the block. A node without the state of an old block gives an
   * error: then the scan reads the current code.
   * @param {Address} address
   * @param {number} blockNumber
   * @returns {Promise<Hex>}
   */
  const readCodeAt = async (address, blockNumber) => {
    try {
      return await request('eth_getCode', [address, toBlockTag(blockNumber)]);
    } catch {
      return request('eth_getCode', [address, 'latest']);
    }
  };

  /**
   * @param {RawTransaction} tx transaction without a recipient
   * @param {number} blockNumber
   * @returns {Promise<RawCreation | null>} null if the transaction failed
   */
  const readDirectCreation = async (tx, blockNumber) => {
    /** @type {RawReceipt | null} */
    const receipt = await request('eth_getTransactionReceipt', [tx.hash]);
    if (!receipt) throw new Error(`Receipt of ${tx.hash} is not available`);
    if (receipt.status !== '0x1' || !receipt.contractAddress) return null;
    const address = toAddress(receipt.contractAddress);
    return {
      address,
      creator: toAddress(tx.from),
      txFrom: toAddress(tx.from),
      txTo: null,
      txHash: tx.hash,
      kind: 'direct',
      code: await readCodeAt(address, blockNumber),
      initCode: tx.input,
    };
  };

  /**
   * @param {number} blockNumber
   * @param {(txHash: Hex) => boolean} [isWanted] not set: all the transactions
   * @returns {Promise<RawCreation[]>}
   */
  const traceBlock = async (blockNumber, isWanted) => {
    /** @type {TxTrace[]} */
    const traces = await request('debug_traceBlockByNumber', [toBlockTag(blockNumber), TRACER]);
    return traces.flatMap(({ txHash, result }) =>
      result && (!isWanted || isWanted(txHash)) ? collectTxCreations(result, txHash) : [],
    );
  };

  /**
   * Traces the given transactions of one block. The node executes the block again up to the
   * traced transaction, so one trace of the block is cheaper than two traces of transactions.
   * @param {number} blockNumber
   * @param {RawTransaction[]} txs
   * @returns {Promise<RawCreation[]>}
   */
  const traceTransactions = async (blockNumber, txs) => {
    if (txs.length === 0) return [];
    if (txs.length > 1) {
      const hashes = new Set(txs.map((it) => it.hash));
      return traceBlock(blockNumber, (txHash) => hashes.has(txHash));
    }
    /** @type {CallFrame} */
    const frame = await request('debug_traceTransaction', [txs[0].hash, TRACER]);
    return collectTxCreations(frame, txs[0].hash);
  };

  /**
   * @param {number} blockNumber
   * @param {RawTransaction[]} txs transactions without a recipient
   * @returns {Promise<RawCreation[]>}
   */
  const readDirectCreations = async (blockNumber, txs) => {
    const creations = await Promise.all(txs.map((it) => readDirectCreation(it, blockNumber)));
    return creations.filter((it) => it !== null);
  };

  /**
   * @param {RawBlock} block
   * @param {RawCreation[]} creations
   * @param {boolean} [isPartial]
   * @returns {BlockCreations}
   */
  const toBlockCreations = (block, creations, isPartial = false) => ({
    blockNumber: Number(block.number),
    blockTime: Number(block.timestamp),
    creations,
    isPartial,
  });

  /**
   * @param {RawBlock} block block with full transactions
   * @param {ScanScope} scope
   * @returns {RawTransaction[]}
   */
  const selectTransactions = (block, scope) => {
    if (scope.kind === 'all') return block.transactions;
    return block.transactions.filter(
      (tx) =>
        scope.isWatched(toAddress(tx.from)) ||
        (tx.to !== null && scope.isWatched(toAddress(tx.to))),
    );
  };

  /** @type {ScanBlock} */
  const scanWithTrace = async (blockNumber, scope) => {
    if (scope.kind === 'all') {
      const [block, creations] = await Promise.all([
        readBlock(blockNumber, false),
        traceBlock(blockNumber),
      ]);
      return toBlockCreations(block, creations);
    }
    const block = await readBlock(blockNumber, true);
    const txs = selectTransactions(block, scope);
    return toBlockCreations(block, await traceTransactions(blockNumber, txs));
  };

  /**
   * @param {number} blockNumber
   * @param {ScanScope} scope
   * @param {boolean} isPartial the scan replaces a trace that the node could not make
   * @returns {Promise<BlockCreations>}
   */
  const scanDirect = async (blockNumber, scope, isPartial) => {
    const block = await readBlock(blockNumber, true);
    const txs = selectTransactions(block, scope).filter((it) => it.to === null);
    return toBlockCreations(block, await readDirectCreations(blockNumber, txs), isPartial);
  };

  /** @type {Map<number, number>} error answers to the trace of a block, by block number */
  const traceFailures = new Map();

  /**
   * Counts an error answer of the node to the trace of a block.
   * @param {number} blockNumber
   * @param {unknown} err
   * @returns {boolean} true on the failure number `TRACE_ATTEMPTS`
   */
  const hasTraceFailedEnough = (blockNumber, err) => {
    if (!isNodeAnswer(err)) return false;
    const failures = (traceFailures.get(blockNumber) ?? 0) + 1;
    traceFailures.set(blockNumber, failures);
    return failures >= TRACE_ATTEMPTS;
  };

  return async (blockNumber, scope) => {
    if (!trace) return scanDirect(blockNumber, scope, false);
    try {
      const scan = await scanWithTrace(blockNumber, scope);
      traceFailures.delete(blockNumber);
      return scan;
    } catch (err) {
      if (!isStateMissing(err) && !hasTraceFailedEnough(blockNumber, err)) throw err;
      traceFailures.delete(blockNumber);
      return scanDirect(blockNumber, scope, true);
    }
  };
};
