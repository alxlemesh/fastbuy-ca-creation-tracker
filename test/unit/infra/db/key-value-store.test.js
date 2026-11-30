import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { initDB } from '#src/infra/db/db.js';
import { createKeyValueStore } from '#src/infra/db/key-value-store.js';
import { mockLogger } from '#test/_support/mocks/logger.js';

const createStore = () => createKeyValueStore(initDB({ path: ':memory:' }, mockLogger));

describe('createKeyValueStore', () => {
  it('returns undefined for an unknown key', () => {
    assert.equal(createStore().get('missing'), undefined);
  });

  it('returns the value that was set', () => {
    const store = createStore();

    store.set('cursor', '100');

    assert.equal(store.get('cursor'), '100');
  });

  it('replaces the value of a key', () => {
    const store = createStore();
    store.set('cursor', '100');

    store.set('cursor', '101');

    assert.equal(store.get('cursor'), '101');
  });
});
