import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { createContractStore } from '#src/infra/db/contract-store.js';
import { initDB } from '#src/infra/db/db.js';
import { createTestContract } from '#test/_support/factories/creation.js';
import { CONTRACT_A, CONTRACT_B } from '#test/_support/fixtures/addresses.js';
import { mockLogger } from '#test/_support/mocks/logger.js';

/** @type {string[]} */
const directories = [];

const createDbPath = () => {
  const directory = mkdtempSync(join(tmpdir(), 'ca-tracker-'));
  directories.push(directory);
  return join(directory, 'nested', 'tracker.db');
};

describe('initDB', () => {
  afterEach(() => {
    for (const directory of directories.splice(0)) rmSync(directory, { recursive: true });
  });

  it('creates the folder of the database file', () => {
    const db = initDB({ path: createDbPath() }, mockLogger);

    assert.equal(db.open, true);
    db.close();
  });

  it('keeps the data between two openings', () => {
    const path = createDbPath();
    const first = initDB({ path }, mockLogger);
    createContractStore(first).insert(createTestContract({ reason: 'manual' }), null);
    first.close();

    const second = initDB({ path }, mockLogger);

    assert.equal(createContractStore(second).get(CONTRACT_A)?.reason, 'manual');
    second.close();
  });

  it('gives the reason manual to a contract with the legacy reference mark', () => {
    const path = createDbPath();
    const first = initDB({ path }, mockLogger);
    const store = createContractStore(first);
    store.insert(createTestContract({ address: CONTRACT_A }), null);
    store.insert(createTestContract({ address: CONTRACT_B, reason: 'watched' }), null);
    first.prepare('UPDATE contracts SET is_reference = 1').run();
    first.close();

    const second = initDB({ path }, mockLogger);

    const migrated = createContractStore(second);
    assert.equal(migrated.get(CONTRACT_A)?.reason, 'manual');
    assert.equal(migrated.get(CONTRACT_B)?.reason, 'watched');
    second.close();
  });
});
