/* eslint-disable camelcase */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  makeDumpStorage,
  makeReadCreationState,
  makeReadStorage,
} from '#src/infra/blockchain/contract-state.js';
import { CONTRACT_A, CONTRACT_B, TX_HASH } from '#test/_support/fixtures/addresses.js';
import { createRecordingLogger } from '#test/_support/mocks/logger.js';

/**
 * @import { Hex } from '#src/app/domain/types.ts'
 */

/**
 * @param {number} value
 * @returns {Hex} 32-byte word
 */
const toWord = (value) => `0x${value.toString(16).padStart(64, '0')}`;

/**
 * Creates a node that answers each method with the result of its handler.
 * @param {Record<string, (params: any[]) => unknown>} handlers
 */
const createTestClient = (handlers) => {
  /** @type {{method: string, params: any[]}[]} */
  const requests = [];
  return {
    requests,
    /** @type {any} */
    request: async (/** @type {{method: string, params: any[]}} */ { method, params }) => {
      requests.push({ method, params });
      return handlers[method](params);
    },
  };
};

const failRequest = () => {
  throw Object.assign(new Error('historical state is not available'), { code: -32000 });
};

describe('makeReadCreationState', () => {
  it('returns the transaction input and the slots that the transaction wrote to the contract', async () => {
    const client = createTestClient({
      eth_getTransactionByHash: () => ({ input: '0x6080aa' }),
      debug_traceTransaction: () => ({
        pre: {},
        post: {
          [CONTRACT_A]: { storage: { [toWord(2)]: toWord(20), [toWord(1)]: toWord(10) } },
          [CONTRACT_B]: { storage: { [toWord(9)]: toWord(90) } },
        },
      }),
    });
    const read = makeReadCreationState({ client, trace: true, logger: createRecordingLogger() });

    const state = await read(TX_HASH, CONTRACT_A);

    assert.deepEqual(state, {
      txInput: '0x6080aa',
      storage: [
        { slot: toWord(1), value: toWord(10) },
        { slot: toWord(2), value: toWord(20) },
      ],
    });
  });

  it('asks the node for the state difference of the transaction', async () => {
    const client = createTestClient({
      eth_getTransactionByHash: () => ({ input: '0x' }),
      debug_traceTransaction: () => ({ pre: {}, post: {} }),
    });
    const read = makeReadCreationState({ client, trace: true, logger: createRecordingLogger() });

    await read(TX_HASH, CONTRACT_A);

    const trace = client.requests.find((it) => it.method === 'debug_traceTransaction');
    assert.equal(trace?.params[0], TX_HASH);
    assert.equal(trace?.params[1].tracer, 'prestateTracer');
    assert.deepEqual(trace?.params[1].tracerConfig, { diffMode: true });
  });

  it('finds the contract in a trace that has the address in another letter case', async () => {
    const client = createTestClient({
      eth_getTransactionByHash: () => ({ input: '0x' }),
      debug_traceTransaction: () => ({
        post: {
          [CONTRACT_A.toUpperCase().replace('0X', '0x')]: { storage: { [toWord(1)]: toWord(7) } },
        },
      }),
    });
    const read = makeReadCreationState({ client, trace: true, logger: createRecordingLogger() });

    const { storage } = await read(TX_HASH, CONTRACT_A);

    assert.deepEqual(storage, [{ slot: toWord(1), value: toWord(7) }]);
  });

  it('returns an empty storage if the transaction wrote no slot of the contract', async () => {
    const client = createTestClient({
      eth_getTransactionByHash: () => ({ input: '0x' }),
      debug_traceTransaction: () => ({ pre: {}, post: { [CONTRACT_A]: { nonce: 1 } } }),
    });
    const read = makeReadCreationState({ client, trace: true, logger: createRecordingLogger() });

    assert.deepEqual((await read(TX_HASH, CONTRACT_A)).storage, []);
  });

  it('returns null as the storage and keeps the input if the node cannot trace the transaction', async () => {
    const logger = createRecordingLogger();
    const client = createTestClient({
      eth_getTransactionByHash: () => ({ input: '0x6080' }),
      debug_traceTransaction: failRequest,
    });
    const read = makeReadCreationState({ client, trace: true, logger });

    const state = await read(TX_HASH, CONTRACT_A);

    assert.deepEqual(state, { txInput: '0x6080', storage: null });
    assert.equal(logger.find('Failed to trace the creation transaction').level, 'warn');
  });

  it('returns null as the input if the node does not have the transaction', async () => {
    const client = createTestClient({
      eth_getTransactionByHash: () => null,
      debug_traceTransaction: () => ({ post: {} }),
    });
    const read = makeReadCreationState({ client, trace: true, logger: createRecordingLogger() });

    assert.equal((await read(TX_HASH, CONTRACT_A)).txInput, null);
  });

  it('returns null as the input if the request of the transaction fails', async () => {
    const logger = createRecordingLogger();
    const client = createTestClient({
      eth_getTransactionByHash: failRequest,
      debug_traceTransaction: () => ({ post: {} }),
    });
    const read = makeReadCreationState({ client, trace: true, logger });

    assert.deepEqual(await read(TX_HASH, CONTRACT_A), { txInput: null, storage: [] });
    assert.equal(logger.find('Failed to read the creation transaction').level, 'warn');
  });

  it('does not ask for a trace if the trace API is off', async () => {
    const client = createTestClient({ eth_getTransactionByHash: () => ({ input: '0x6080' }) });
    const read = makeReadCreationState({ client, trace: false, logger: createRecordingLogger() });

    const state = await read(TX_HASH, CONTRACT_A);

    assert.deepEqual(state, { txInput: '0x6080', storage: null });
    assert.deepEqual(
      client.requests.map((it) => it.method),
      ['eth_getTransactionByHash'],
    );
  });
});

describe('makeReadStorage', () => {
  it('returns the current values in the order of the slots', async () => {
    const client = createTestClient({
      eth_getStorageAt: ([, slot]) => (slot === toWord(1) ? toWord(10) : toWord(20)),
    });
    const readStorage = makeReadStorage({ client, logger: createRecordingLogger() });

    const values = await readStorage(CONTRACT_A, [toWord(2), toWord(1)]);

    assert.deepEqual(values, [toWord(20), toWord(10)]);
    assert.deepEqual(client.requests[0].params, [CONTRACT_A, toWord(2), 'latest']);
  });

  it('returns null if the node fails', async () => {
    const logger = createRecordingLogger();
    const readStorage = makeReadStorage({
      client: createTestClient({ eth_getStorageAt: failRequest }),
      logger,
    });

    assert.equal(await readStorage(CONTRACT_A, [toWord(1)]), null);
    assert.equal(logger.find('Failed to read the storage').level, 'warn');
  });

  it('sends no request for an empty slot list', async () => {
    const client = createTestClient({});
    const readStorage = makeReadStorage({ client, logger: createRecordingLogger() });

    assert.deepEqual(await readStorage(CONTRACT_A, []), []);
    assert.equal(client.requests.length, 0);
  });
});

describe('makeDumpStorage', () => {
  const BLOCK = { hash: `0x${'bb'.repeat(32)}`, number: '0x1f4' };

  it('returns the slots of the contract at the latest block with the key of the next page', async () => {
    const client = createTestClient({
      eth_getBlockByNumber: () => BLOCK,
      debug_storageRangeAt: () => ({
        storage: {
          [toWord(200)]: { key: null, value: toWord(2) },
          [toWord(100)]: { key: toWord(5), value: toWord(1) },
        },
        nextKey: toWord(300),
      }),
    });
    const dumpStorage = makeDumpStorage({ client, logger: createRecordingLogger() });

    const dump = await dumpStorage(CONTRACT_A, toWord(50), 500);

    assert.deepEqual(dump, {
      blockNumber: 500,
      entries: [
        { hashedKey: toWord(100), slot: toWord(5), value: toWord(1) },
        { hashedKey: toWord(200), slot: null, value: toWord(2) },
      ],
      nextKey: toWord(300),
    });
    assert.deepEqual(client.requests[0].params, ['latest', false]);
    assert.deepEqual(client.requests[1].params, [BLOCK.hash, 0, CONTRACT_A, toWord(50), 500]);
  });

  it('starts the first page at the zero key', async () => {
    const client = createTestClient({
      eth_getBlockByNumber: () => BLOCK,
      debug_storageRangeAt: () => ({ storage: {}, nextKey: null }),
    });
    const dumpStorage = makeDumpStorage({ client, logger: createRecordingLogger() });

    const dump = await dumpStorage(CONTRACT_A, null, 500);

    assert.deepEqual(dump, { blockNumber: 500, entries: [], nextKey: null });
    assert.equal(client.requests[1].params[3], toWord(0));
  });

  it('returns null if the node has no storage dump', async () => {
    const logger = createRecordingLogger();
    const client = createTestClient({
      eth_getBlockByNumber: () => BLOCK,
      debug_storageRangeAt: failRequest,
    });
    const dumpStorage = makeDumpStorage({ client, logger });

    assert.equal(await dumpStorage(CONTRACT_A, null, 500), null);
    assert.equal(logger.find('Failed to dump the storage').level, 'warn');
  });
});
