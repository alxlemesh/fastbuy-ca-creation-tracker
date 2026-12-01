import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { WebAdapter } from '#src/infra/web/web-adapter.js';
import { createTestContract } from '#test/_support/factories/creation.js';
import {
  createTestContractView,
  createTestDiffView,
  createTestStorageView,
} from '#test/_support/factories/views.js';
import { CONTRACT_A, CONTRACT_B, CONTRACT_C } from '#test/_support/fixtures/addresses.js';
import { createRecordingLogger } from '#test/_support/mocks/logger.js';

/**
 * @import { ContractExplorer } from '#src/app/contract-explorer.js'
 */

/** @type {WebAdapter[]} */
const adapters = [];

/**
 * Starts an adapter on a free port with an explorer that knows the contracts A and B: B was the
 * best match of A.
 * @param {Partial<ContractExplorer>} [overrides] methods of the explorer
 */
const startAdapter = async (overrides = {}) => {
  const contracts = {
    [CONTRACT_A]: createTestContract({
      reason: 'similar',
      matchAddress: CONTRACT_B,
      matchScore: 0.9,
    }),
    [CONTRACT_B]: createTestContract({ address: CONTRACT_B, reason: 'watched' }),
  };
  /** @type {{name: string, args: unknown[]}[]} */
  const calls = [];
  /** @type {ConstructorParameters<typeof WebAdapter>[0]['explorer']} */
  const explorer = {
    listContracts: (page) => {
      calls.push({ name: 'listContracts', args: [page] });
      return { contracts: Object.values(contracts), total: 120 };
    },
    getContract: (address) => contracts[address],
    getContractView: async (address) =>
      contracts[address] ? createTestContractView({ contract: contracts[address] }) : null,
    getStorageView: async (address, startKey) => {
      calls.push({ name: 'getStorageView', args: [address, startKey] });
      return contracts[address] ? createTestStorageView({ contract: contracts[address] }) : null;
    },
    getDiffView: async (address, baseAddress) =>
      contracts[address] && contracts[baseAddress]
        ? { ok: true, view: createTestDiffView() }
        : { ok: false, reason: `${baseAddress} is not a recorded contract` },
    ...overrides,
  };
  const logger = createRecordingLogger();
  const adapter = new WebAdapter({
    config: { host: '127.0.0.1', port: 0, explorerUrl: 'https://bscscan.com', pageSize: 50 },
    logger,
    explorer,
  });
  adapters.push(adapter);
  await adapter.start();

  /**
   * @param {string} path
   * @param {RequestInit} [init]
   */
  const request = (path, init) =>
    fetch(`http://127.0.0.1:${adapter.port}${path}`, { redirect: 'manual', ...init });

  return { adapter, request, calls, logger };
};

afterEach(async () => {
  await Promise.all(adapters.splice(0).map((adapter) => adapter.stop()));
});

describe('WebAdapter', () => {
  it('serves the list of the contracts as an HTML page', async () => {
    const { request } = await startAdapter();

    const response = await request('/');

    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.match(await response.text(), new RegExp(`href="/contract/${CONTRACT_A}"`));
  });

  it('forbids scripts and outside resources on its pages', async () => {
    const { request } = await startAdapter();

    const response = await request('/');

    assert.equal(
      response.headers.get('content-security-policy'),
      `default-src 'none'; style-src 'unsafe-inline'`,
    );
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  });

  it('lists the page of contracts that the query selects', async () => {
    const { request, calls } = await startAdapter();

    await request('/?page=3');

    assert.deepEqual(calls, [{ name: 'listContracts', args: [{ limit: 50, offset: 100 }] }]);
  });

  it('lists the first page for a page number that is not a positive integer', async () => {
    const { request, calls } = await startAdapter();

    await request('/?page=abc');
    await request('/?page=-2');

    assert.deepEqual(
      calls.map((it) => it.args[0]),
      [
        { limit: 50, offset: 0 },
        { limit: 50, offset: 0 },
      ],
    );
  });

  it('serves the page of a recorded contract', async () => {
    const { request } = await startAdapter();

    const response = await request(`/contract/${CONTRACT_A}`);

    assert.equal(response.status, 200);
    assert.match(await response.text(), new RegExp(`<code>${CONTRACT_A}</code>`));
  });

  it('reads an address in upper case as the same contract', async () => {
    const { request } = await startAdapter();

    const response = await request(`/contract/0x${CONTRACT_A.slice(2).toUpperCase()}`);

    assert.equal(response.status, 200);
  });

  it('answers 404 for a contract that is not recorded', async () => {
    const { request } = await startAdapter();

    const response = await request(`/contract/${CONTRACT_C}`);

    assert.equal(response.status, 404);
    assert.match(await response.text(), /is not a recorded contract/);
  });

  it('answers 404 for a path with a text that is not an address', async () => {
    const { request } = await startAdapter();

    assert.equal((await request('/contract/0x123')).status, 404);
    assert.equal((await request(`/diff/${CONTRACT_A}/nothing`)).status, 404);
  });

  it('serves the current storage of a recorded contract from its first page', async () => {
    const { request, calls } = await startAdapter();

    const response = await request(`/contract/${CONTRACT_A}/storage`);

    assert.equal(response.status, 200);
    assert.match(await response.text(), /Storage of/);
    assert.deepEqual(calls, [{ name: 'getStorageView', args: [CONTRACT_A, null] }]);
  });

  it('serves the page of the storage that starts at the key of the query', async () => {
    const { request, calls } = await startAdapter();
    const key = `0x${'ab'.repeat(32)}`;

    await request(`/contract/${CONTRACT_A}/storage?start=${key}`);

    assert.deepEqual(calls, [{ name: 'getStorageView', args: [CONTRACT_A, key] }]);
  });

  it('serves the first page of the storage for a start that is not a storage key', async () => {
    const { request, calls } = await startAdapter();

    await request(`/contract/${CONTRACT_A}/storage?start=0x12`);

    assert.deepEqual(calls, [{ name: 'getStorageView', args: [CONTRACT_A, null] }]);
  });

  it('answers 404 for the storage of a contract that is not recorded', async () => {
    const { request } = await startAdapter();

    const response = await request(`/contract/${CONTRACT_C}/storage`);

    assert.equal(response.status, 404);
  });

  it('answers 404 for an unknown page of a contract', async () => {
    const { request } = await startAdapter();

    assert.equal((await request(`/contract/${CONTRACT_A}/admin`)).status, 404);
  });

  it('serves the diff of two contracts', async () => {
    const { request } = await startAdapter();

    const response = await request(`/diff/${CONTRACT_A}/${CONTRACT_B}`);

    assert.equal(response.status, 200);
    assert.match(await response.text(), /class="r add"/);
  });

  it('answers 404 with the reason for a diff that the explorer cannot make', async () => {
    const { request } = await startAdapter();

    const response = await request(`/diff/${CONTRACT_A}/${CONTRACT_C}`);

    assert.equal(response.status, 404);
    assert.match(await response.text(), new RegExp(`${CONTRACT_C} is not a recorded contract`));
  });

  it('redirects the diff of one contract to the diff with its best match at creation', async () => {
    const { request } = await startAdapter();

    const response = await request(`/diff/${CONTRACT_A}`);

    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), `/diff/${CONTRACT_A}/${CONTRACT_B}`);
  });

  it('answers 404 for the diff of a contract that had no match at creation', async () => {
    const { request } = await startAdapter();

    const response = await request(`/diff/${CONTRACT_B}`);

    assert.equal(response.status, 404);
    assert.match(await response.text(), /had no match at its creation/);
  });

  it('answers 404 for an unknown path', async () => {
    const { request } = await startAdapter();

    assert.equal((await request('/admin')).status, 404);
    assert.equal((await request('/contract')).status, 404);
  });

  it('answers 405 for a method that is not GET or HEAD', async () => {
    const { request } = await startAdapter();

    const response = await request('/', { method: 'POST' });

    assert.equal(response.status, 405);
    assert.equal(response.headers.get('allow'), 'GET, HEAD');
  });

  it('answers a HEAD request without a body', async () => {
    const { request } = await startAdapter();

    const response = await request('/', { method: 'HEAD' });

    assert.equal(response.status, 200);
    assert.equal(await response.text(), '');
  });

  it('answers 500 and logs the error if a page cannot be built', async () => {
    const { request, logger } = await startAdapter({
      getContractView: async () => {
        throw new Error('database is closed');
      },
    });

    const response = await request(`/contract/${CONTRACT_A}`);

    assert.equal(response.status, 500);
    assert.doesNotMatch(await response.text(), /database is closed/);
    assert.equal(logger.find('Failed to serve a page').obj.err.message, 'database is closed');
  });

  it('does not accept requests after stop', async () => {
    const { adapter, request } = await startAdapter();

    await adapter.stop();

    await assert.rejects(request('/'));
  });
});
