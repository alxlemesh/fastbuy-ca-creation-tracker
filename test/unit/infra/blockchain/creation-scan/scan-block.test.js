/* eslint-disable camelcase */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  collectCreations,
  detectTraceSupport,
  makeScanBlock,
} from '#src/infra/blockchain/creation-scan/scan-block.js';
import {
  CONTRACT_A,
  CONTRACT_B,
  CONTRACT_C,
  DEPLOYER,
  FACTORY,
  OTHER_DEPLOYER,
  OTHER_TX_HASH,
  TX_HASH,
} from '#test/_support/fixtures/addresses.js';

/**
 * @import { Address } from '#src/app/domain/types.ts'
 * @import { ScanScope } from '#src/app/types/core.ts'
 * @import { CallFrame, RawTransaction } from '#src/infra/blockchain/creation-scan/types.ts'
 */

const BLOCK_NUMBER = 256;
const BLOCK_TAG = '0x100';
const BLOCK_TIME = 1_700_000_000;

/** @type {ScanScope} */
const ALL = { kind: 'all' };

/**
 * @param {Address[]} addresses
 * @returns {ScanScope}
 */
const watching = (...addresses) => ({
  kind: 'watched',
  isWatched: (address) => addresses.includes(address),
});

/**
 * @param {Partial<RawTransaction>} [overrides]
 * @returns {RawTransaction}
 */
const createTx = (overrides = {}) => ({
  hash: TX_HASH,
  from: DEPLOYER,
  to: null,
  input: '0x6001',
  ...overrides,
});

/**
 * @param {Partial<CallFrame>} [overrides]
 * @returns {CallFrame}
 */
const createCallFrame = (overrides = {}) => ({
  type: 'CALL',
  from: DEPLOYER,
  to: FACTORY,
  input: '0x',
  ...overrides,
});

/**
 * @param {Partial<CallFrame>} [overrides]
 * @returns {CallFrame}
 */
const createCreateFrame = (overrides = {}) => ({
  type: 'CREATE2',
  from: FACTORY,
  to: CONTRACT_A,
  input: '0x6001',
  output: '0x6002',
  ...overrides,
});

/**
 * Creates a client that answers from a table of handlers and keeps the requests.
 * @param {Record<string, (...params: any[]) => any>} handlers by RPC method
 */
const createMockClient = (handlers) => {
  /** @type {{method: string, params: any[]}[]} */
  const requests = [];
  return {
    requests,
    /** @param {string} method */
    count: (method) => requests.filter((it) => it.method === method).length,
    request: /** @type {any} */ (
      async (/** @type {{method: string, params: any[]}} */ { method, params }) => {
        requests.push({ method, params });
        const handler = handlers[method];
        if (!handler) throw new Error(`the method ${method} does not exist/is not available`);
        return handler(...params);
      }
    ),
  };
};

/** @param {RawTransaction[]} transactions */
const createBlock = (transactions) => ({
  number: BLOCK_TAG,
  timestamp: `0x${BLOCK_TIME.toString(16)}`,
  transactions,
});

describe('collectCreations', () => {
  const tx = { txHash: TX_HASH, txFrom: DEPLOYER, txTo: FACTORY };

  it('collects an inner creation with its creator and codes', () => {
    /** @type {import('#src/app/domain/types.ts').RawCreation[]} */
    const creations = [];

    collectCreations(createCallFrame({ calls: [createCreateFrame()] }), tx, creations);

    assert.deepEqual(creations, [
      {
        address: CONTRACT_A,
        creator: FACTORY,
        txFrom: DEPLOYER,
        txTo: FACTORY,
        txHash: TX_HASH,
        kind: 'create2',
        code: '0x6002',
        initCode: '0x6001',
      },
    ]);
  });

  it('marks the top frame of a creation transaction as direct', () => {
    /** @type {import('#src/app/domain/types.ts').RawCreation[]} */
    const creations = [];

    collectCreations(createCreateFrame({ type: 'CREATE', from: DEPLOYER }), tx, creations);

    assert.equal(creations[0].kind, 'direct');
  });

  it('collects the creations inside a creation', () => {
    /** @type {import('#src/app/domain/types.ts').RawCreation[]} */
    const creations = [];
    const frame = createCreateFrame({
      type: 'CREATE',
      from: DEPLOYER,
      calls: [createCreateFrame({ type: 'CREATE', from: CONTRACT_A, to: CONTRACT_B })],
    });

    collectCreations(frame, tx, creations);

    assert.deepEqual(
      creations.map((it) => [it.address, it.kind, it.creator]),
      [
        [CONTRACT_A, 'direct', DEPLOYER],
        [CONTRACT_B, 'create', CONTRACT_A],
      ],
    );
  });

  it('skips a failed creation', () => {
    /** @type {import('#src/app/domain/types.ts').RawCreation[]} */
    const creations = [];

    collectCreations(
      createCallFrame({ calls: [createCreateFrame({ error: 'out of gas' })] }),
      tx,
      creations,
    );

    assert.deepEqual(creations, []);
  });

  it('skips the creations inside a reverted frame', () => {
    /** @type {import('#src/app/domain/types.ts').RawCreation[]} */
    const creations = [];
    const reverted = createCallFrame({
      error: 'execution reverted',
      calls: [createCreateFrame()],
    });

    collectCreations(createCallFrame({ calls: [reverted] }), tx, creations);

    assert.deepEqual(creations, []);
  });

  it('lowercases the addresses', () => {
    /** @type {import('#src/app/domain/types.ts').RawCreation[]} */
    const creations = [];

    collectCreations(
      createCreateFrame({ to: '0x00000000000000000000000000000000000000A1' }),
      tx,
      creations,
    );

    assert.equal(creations[0].address, CONTRACT_A);
  });
});

describe('detectTraceSupport', () => {
  it('reports support if the node returns traces', async () => {
    const client = createMockClient({ debug_traceBlockByNumber: () => [] });

    assert.deepEqual(await detectTraceSupport(client), { supported: true });
  });

  it('reports the reason if the node rejects the method', async () => {
    const client = createMockClient({});

    const result = await detectTraceSupport(client);

    assert.equal(result.supported, false);
    assert.match(/** @type {{reason: string}} */ (result).reason, /debug_traceBlockByNumber/);
  });
});

describe('makeScanBlock', () => {
  describe('without trace', () => {
    it('returns the direct creation with the code at the block', async () => {
      const client = createMockClient({
        eth_getBlockByNumber: () => createBlock([createTx()]),
        eth_getTransactionReceipt: () => ({ status: '0x1', contractAddress: CONTRACT_A }),
        eth_getCode: () => '0x6002',
      });

      const scan = await makeScanBlock({ client, trace: false })(BLOCK_NUMBER, ALL);

      assert.deepEqual(scan, {
        blockNumber: BLOCK_NUMBER,
        blockTime: BLOCK_TIME,
        isPartial: false,
        creations: [
          {
            address: CONTRACT_A,
            creator: DEPLOYER,
            txFrom: DEPLOYER,
            txTo: null,
            txHash: TX_HASH,
            kind: 'direct',
            code: '0x6002',
            initCode: '0x6001',
          },
        ],
      });
      assert.deepEqual(client.requests[0].params, [BLOCK_TAG, true]);
      assert.deepEqual(client.requests.at(-1)?.params, [CONTRACT_A, BLOCK_TAG]);
    });

    it('skips a failed creation transaction', async () => {
      const client = createMockClient({
        eth_getBlockByNumber: () => createBlock([createTx()]),
        eth_getTransactionReceipt: () => ({ status: '0x0', contractAddress: null }),
      });

      const scan = await makeScanBlock({ client, trace: false })(BLOCK_NUMBER, ALL);

      assert.deepEqual(scan.creations, []);
    });

    it('does not read the receipt of a transaction with a recipient', async () => {
      const client = createMockClient({
        eth_getBlockByNumber: () => createBlock([createTx({ to: FACTORY })]),
      });

      const scan = await makeScanBlock({ client, trace: false })(BLOCK_NUMBER, ALL);

      assert.deepEqual(scan.creations, []);
      assert.equal(client.count('eth_getTransactionReceipt'), 0);
    });

    it('reads the current code if the node has no state of the block', async () => {
      const client = createMockClient({
        eth_getBlockByNumber: () => createBlock([createTx()]),
        eth_getTransactionReceipt: () => ({ status: '0x1', contractAddress: CONTRACT_A }),
        eth_getCode: (/** @type {string} */ _address, /** @type {string} */ block) => {
          if (block !== 'latest') throw new Error('missing trie node');
          return '0x6003';
        },
      });

      const scan = await makeScanBlock({ client, trace: false })(BLOCK_NUMBER, ALL);

      assert.equal(scan.creations[0].code, '0x6003');
    });

    it('returns only the creations of watched senders in the watched scope', async () => {
      const client = createMockClient({
        eth_getBlockByNumber: () =>
          createBlock([createTx(), createTx({ hash: OTHER_TX_HASH, from: OTHER_DEPLOYER })]),
        eth_getTransactionReceipt: () => ({ status: '0x1', contractAddress: CONTRACT_A }),
        eth_getCode: () => '0x6002',
      });

      const scan = await makeScanBlock({ client, trace: false })(
        BLOCK_NUMBER,
        watching(OTHER_DEPLOYER),
      );

      assert.equal(scan.creations.length, 1);
      assert.equal(scan.creations[0].txHash, OTHER_TX_HASH);
      assert.equal(client.count('eth_getTransactionReceipt'), 1);
    });

    it('throws if the node does not have the block', async () => {
      const client = createMockClient({ eth_getBlockByNumber: () => null });

      await assert.rejects(
        makeScanBlock({ client, trace: false })(BLOCK_NUMBER, ALL),
        /Block 256 is not available/,
      );
    });

    it('throws if the node does not have the receipt', async () => {
      const client = createMockClient({
        eth_getBlockByNumber: () => createBlock([createTx()]),
        eth_getTransactionReceipt: () => null,
      });

      await assert.rejects(
        makeScanBlock({ client, trace: false })(BLOCK_NUMBER, ALL),
        /Receipt of .* is not available/,
      );
    });
  });

  describe('with trace', () => {
    it('traces the block in the all scope and returns direct and inner creations', async () => {
      const client = createMockClient({
        eth_getBlockByNumber: () => createBlock([]),
        debug_traceBlockByNumber: () => [
          { txHash: TX_HASH, result: createCreateFrame({ type: 'CREATE', from: DEPLOYER }) },
          {
            txHash: OTHER_TX_HASH,
            result: createCallFrame({
              from: OTHER_DEPLOYER,
              calls: [createCreateFrame({ to: CONTRACT_B })],
            }),
          },
        ],
      });

      const scan = await makeScanBlock({ client, trace: true })(BLOCK_NUMBER, ALL);

      assert.equal(scan.blockTime, BLOCK_TIME);
      assert.deepEqual(
        scan.creations.map((it) => [it.address, it.kind, it.txFrom, it.txTo, it.txHash]),
        [
          [CONTRACT_A, 'direct', DEPLOYER, null, TX_HASH],
          [CONTRACT_B, 'create2', OTHER_DEPLOYER, FACTORY, OTHER_TX_HASH],
        ],
      );
      assert.deepEqual(client.requests[0].params, [BLOCK_TAG, false]);
    });

    it('skips a transaction whose trace has no result', async () => {
      const client = createMockClient({
        eth_getBlockByNumber: () => createBlock([]),
        debug_traceBlockByNumber: () => [{ txHash: TX_HASH, error: 'tracer failed' }],
      });

      const scan = await makeScanBlock({ client, trace: true })(BLOCK_NUMBER, ALL);

      assert.deepEqual(scan.creations, []);
    });

    it('does not trace a block without transactions of watched addresses', async () => {
      const client = createMockClient({
        eth_getBlockByNumber: () => createBlock([createTx({ to: FACTORY })]),
      });

      const scan = await makeScanBlock({ client, trace: true })(
        BLOCK_NUMBER,
        watching(OTHER_DEPLOYER),
      );

      assert.deepEqual(scan.creations, []);
      assert.equal(client.requests.length, 1);
    });

    it('traces the one transaction that a watched address sent', async () => {
      const client = createMockClient({
        eth_getBlockByNumber: () =>
          createBlock([
            createTx({ to: FACTORY }),
            createTx({ hash: OTHER_TX_HASH, from: OTHER_DEPLOYER, to: FACTORY }),
          ]),
        debug_traceTransaction: () => createCallFrame({ calls: [createCreateFrame()] }),
      });

      const scan = await makeScanBlock({ client, trace: true })(BLOCK_NUMBER, watching(DEPLOYER));

      assert.deepEqual(
        scan.creations.map((it) => [it.address, it.txHash]),
        [[CONTRACT_A, TX_HASH]],
      );
      assert.equal(client.requests.at(-1)?.params[0], TX_HASH);
    });

    it('traces a transaction to a watched address', async () => {
      const client = createMockClient({
        eth_getBlockByNumber: () => createBlock([createTx({ from: OTHER_DEPLOYER, to: FACTORY })]),
        debug_traceTransaction: () =>
          createCallFrame({ from: OTHER_DEPLOYER, calls: [createCreateFrame()] }),
      });

      const scan = await makeScanBlock({ client, trace: true })(BLOCK_NUMBER, watching(FACTORY));

      assert.equal(scan.creations[0].creator, FACTORY);
      assert.equal(scan.creations[0].txFrom, OTHER_DEPLOYER);
    });

    it('reads the direct creations if the node has no state to trace the block', async () => {
      const client = createMockClient({
        eth_getBlockByNumber: () => createBlock([createTx(), createTx({ to: FACTORY })]),
        debug_traceBlockByNumber: () => {
          throw Object.assign(new Error('RPC Request failed.'), {
            details: 'historical state is not available',
          });
        },
        eth_getTransactionReceipt: () => ({ status: '0x1', contractAddress: CONTRACT_A }),
        eth_getCode: () => '0x6002',
      });

      const scan = await makeScanBlock({ client, trace: true })(BLOCK_NUMBER, ALL);

      assert.equal(scan.isPartial, true);
      assert.deepEqual(
        scan.creations.map((it) => [it.address, it.kind]),
        [[CONTRACT_A, 'direct']],
      );
    });

    it('reads the direct creations after the third error answer to the trace of a block', async () => {
      const client = createMockClient({
        eth_getBlockByNumber: () => createBlock([createTx()]),
        debug_traceBlockByNumber: () => {
          throw Object.assign(new Error('tracing failed: nonce too high'), { code: -32000 });
        },
        eth_getTransactionReceipt: () => ({ status: '0x1', contractAddress: CONTRACT_A }),
        eth_getCode: () => '0x6002',
      });
      const scanBlock = makeScanBlock({ client, trace: true });

      await assert.rejects(scanBlock(BLOCK_NUMBER, ALL), /tracing failed/);
      await assert.rejects(scanBlock(BLOCK_NUMBER, ALL), /tracing failed/);
      const scan = await scanBlock(BLOCK_NUMBER, ALL);

      assert.equal(scan.isPartial, true);
      assert.equal(scan.creations[0].address, CONTRACT_A);
    });

    it('counts the error answers of each block separately', async () => {
      const client = createMockClient({
        eth_getBlockByNumber: () => createBlock([]),
        debug_traceBlockByNumber: () => {
          throw Object.assign(new Error('tracing failed'), { code: -32000 });
        },
      });
      const scanBlock = makeScanBlock({ client, trace: true });

      await assert.rejects(scanBlock(BLOCK_NUMBER, ALL));
      await assert.rejects(scanBlock(BLOCK_NUMBER, ALL));

      await assert.rejects(scanBlock(BLOCK_NUMBER + 1, ALL), /tracing failed/);
    });

    it('throws a transport failure of the trace each time', async () => {
      const client = createMockClient({
        eth_getBlockByNumber: () => createBlock([]),
        debug_traceBlockByNumber: () => {
          throw new Error('request timed out');
        },
      });
      const scanBlock = makeScanBlock({ client, trace: true });

      for (let attempt = 0; attempt < 5; attempt++) {
        await assert.rejects(scanBlock(BLOCK_NUMBER, ALL), /request timed out/);
      }
    });

    it('throws a trace error that is not about a missing state', async () => {
      const client = createMockClient({
        eth_getBlockByNumber: () => createBlock([]),
        debug_traceBlockByNumber: () => {
          throw new Error('request timed out');
        },
      });

      await assert.rejects(
        makeScanBlock({ client, trace: true })(BLOCK_NUMBER, ALL),
        /request timed out/,
      );
    });

    it('traces the block one time for several transactions and keeps only theirs', async () => {
      const thirdHash = `0x${'3'.repeat(64)}`;
      const client = createMockClient({
        eth_getBlockByNumber: () =>
          createBlock([
            createTx({ to: FACTORY }),
            createTx({ hash: OTHER_TX_HASH, to: FACTORY }),
            createTx({ hash: /** @type {`0x${string}`} */ (thirdHash), from: OTHER_DEPLOYER }),
          ]),
        debug_traceBlockByNumber: () => [
          { txHash: TX_HASH, result: createCallFrame({ calls: [createCreateFrame()] }) },
          {
            txHash: OTHER_TX_HASH,
            result: createCallFrame({ calls: [createCreateFrame({ to: CONTRACT_B })] }),
          },
          {
            txHash: thirdHash,
            result: createCreateFrame({ type: 'CREATE', from: OTHER_DEPLOYER, to: CONTRACT_C }),
          },
        ],
      });

      const scan = await makeScanBlock({ client, trace: true })(BLOCK_NUMBER, watching(DEPLOYER));

      assert.deepEqual(
        scan.creations.map((it) => it.address),
        [CONTRACT_A, CONTRACT_B],
      );
      assert.equal(client.count('debug_traceBlockByNumber'), 1);
      assert.equal(client.count('debug_traceTransaction'), 0);
    });
  });
});
