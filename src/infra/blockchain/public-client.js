import { createPublicClient as _createPublicClient, http, keccak256, webSocket } from 'viem';
import { toAddress } from '#src/utils/to-address.js';

/**
 * @import { PublicClient } from 'viem'
 * @import { GetHeadBlock, HashCode, ReadCode } from '#src/app/types/core.ts'
 */

/**
 * Creates the RPC client. The scheme of the URL selects the transport: `ws`/`wss` gives
 * WebSocket, any other scheme gives HTTP.
 * @param {string} rpcUrl
 * @returns {PublicClient}
 */
export const createPublicClient = (rpcUrl) =>
  _createPublicClient({
    transport: /^wss?:/i.test(rpcUrl) ? webSocket(rpcUrl) : http(rpcUrl),
  });

/**
 * @param {PublicClient} client
 * @returns {GetHeadBlock}
 */
export const makeGetHeadBlock = (client) => async () =>
  Number(await client.getBlockNumber({ cacheTime: 0 }));

/**
 * @param {PublicClient} client
 * @returns {ReadCode}
 */
export const makeReadCode = (client) => async (address) =>
  (await client.getCode({ address: toAddress(address) })) ?? '0x';

/** @type {HashCode} */
export const hashCode = (code) => keccak256(code);
