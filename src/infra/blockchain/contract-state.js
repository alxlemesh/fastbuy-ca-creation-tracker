/**
 * @import { PublicClient } from 'viem'
 * @import { Address, Hex, StorageSlot } from '#src/app/domain/types.ts'
 * @import { DumpStorage, ReadCreationState, ReadStorage } from '#src/app/types/core.ts'
 * @import { Logger } from '#src/utils/logger.ts'
 */

/**
 * State difference of a transaction from the geth `prestateTracer` in the diff mode. `post`
 * holds only what the transaction changed.
 * @typedef {Object} StateDiff
 * @property {Record<string, { storage?: Record<Hex, Hex> }>} [post]
 */

/**
 * Result of `debug_storageRangeAt`: the slots by the hash of their number. `key` is the slot
 * number; a node that does not keep the preimages of its hashes gives null.
 * @typedef {Object} StorageRange
 * @property {Record<Hex, { key: Hex | null, value: Hex }>} [storage]
 * @property {Hex | null} [nextKey]
 */

const ZERO_KEY = `0x${'0'.repeat(64)}`;

const DIFF_TRACER = {
  tracer: 'prestateTracer',
  tracerConfig: { diffMode: true },
  timeout: '20s',
};

/**
 * Sends a JSON-RPC request. The `debug` methods are not in the typed method list of viem.
 * @param {Pick<PublicClient, 'request'>} client
 * @returns {(method: string, params: unknown[]) => Promise<any>}
 */
const makeRequest = (client) => (method, params) =>
  client.request(/** @type {any} */ ({ method, params }));

/**
 * @param {StateDiff} diff
 * @param {Address} address
 * @returns {StorageSlot[]} slots that the transaction wrote to the address, in the slot order
 */
const collectWrittenSlots = (diff, address) => {
  const account = Object.entries(diff.post ?? {}).find(([key]) => key.toLowerCase() === address);
  return Object.entries(account?.[1].storage ?? {})
    .map(([slot, value]) => ({ slot: /** @type {Hex} */ (slot), value }))
    .sort((a, b) => (a.slot < b.slot ? -1 : 1));
};

/**
 * Creates the reader of a creation transaction.
 *
 * A node without an archive traces only the latest blocks, and a node can have no debug API.
 * Such a failure is expected here: the reader logs it and returns null for the part that the
 * node did not give.
 * @param {Object} param
 * @param {Pick<PublicClient, 'request'>} param.client
 * @param {boolean} param.trace the node has the `debug` trace methods and the reader can use them
 * @param {Logger} param.logger
 * @returns {ReadCreationState}
 */
export const makeReadCreationState = ({ client, trace, logger }) => {
  const request = makeRequest(client);

  /**
   * @param {Hex} txHash
   * @returns {Promise<Hex | null>}
   */
  const readInput = async (txHash) => {
    try {
      const tx = await request('eth_getTransactionByHash', [txHash]);
      return tx?.input ?? null;
    } catch (err) {
      logger.warn({ err, txHash }, 'Failed to read the creation transaction');
      return null;
    }
  };

  /**
   * @param {Hex} txHash
   * @param {Address} address
   * @returns {Promise<StorageSlot[] | null>}
   */
  const readWrittenSlots = async (txHash, address) => {
    if (!trace) return null;
    try {
      return collectWrittenSlots(
        await request('debug_traceTransaction', [txHash, DIFF_TRACER]),
        address,
      );
    } catch (err) {
      logger.warn({ err, txHash, address }, 'Failed to trace the creation transaction');
      return null;
    }
  };

  return async (txHash, address) => {
    const [txInput, storage] = await Promise.all([
      readInput(txHash),
      readWrittenSlots(txHash, address),
    ]);
    return { txInput, storage };
  };
};

/**
 * Creates the reader of the current storage values. A node failure is expected when a page
 * asks for the values: the reader logs it and returns null.
 * @param {Object} param
 * @param {Pick<PublicClient, 'request'>} param.client
 * @param {Logger} param.logger
 * @returns {ReadStorage}
 */
export const makeReadStorage = ({ client, logger }) => {
  const request = makeRequest(client);
  return async (address, slots) => {
    try {
      return await Promise.all(
        slots.map((slot) => request('eth_getStorageAt', [address, slot, 'latest'])),
      );
    } catch (err) {
      logger.warn({ err, address }, 'Failed to read the storage');
      return null;
    }
  };
};

/**
 * Creates the reader of the full storage of a contract.
 *
 * The node gives the state before the first transaction of the latest block, so the dump is
 * one block behind the chain head. A node without the debug API, or without the state of the
 * block, fails; this is expected: the reader logs it and returns null.
 * @param {Object} param
 * @param {Pick<PublicClient, 'request'>} param.client
 * @param {Logger} param.logger
 * @returns {DumpStorage}
 */
export const makeDumpStorage = ({ client, logger }) => {
  const request = makeRequest(client);
  return async (address, startKey, limit) => {
    try {
      const block = await request('eth_getBlockByNumber', ['latest', false]);
      /** @type {StorageRange} */
      const range = await request('debug_storageRangeAt', [
        block.hash,
        0,
        address,
        startKey ?? ZERO_KEY,
        limit,
      ]);
      const entries = Object.entries(range.storage ?? {})
        .map(([hashedKey, { key, value }]) => ({
          hashedKey: /** @type {Hex} */ (hashedKey),
          slot: key ?? null,
          value,
        }))
        .sort((a, b) => (a.hashedKey < b.hashedKey ? -1 : 1));
      return { blockNumber: Number(block.number), entries, nextKey: range.nextKey ?? null };
    } catch (err) {
      logger.warn({ err, address }, 'Failed to dump the storage');
      return null;
    }
  };
};
