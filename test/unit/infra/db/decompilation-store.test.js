import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { initDB } from '#src/infra/db/db.js';
import { createDecompilationStore } from '#src/infra/db/decompilation-store.js';
import { mockLogger } from '#test/_support/mocks/logger.js';

const createStore = () => createDecompilationStore(initDB({ path: ':memory:' }, mockLogger));

const CODE_HASH = '0xaaaa';

describe('createDecompilationStore', () => {
  it('returns undefined for a code that has no result', () => {
    assert.equal(createStore().get(CODE_HASH, 'sevm@1'), undefined);
  });

  it('returns the source that was saved', () => {
    const store = createStore();

    store.save(CODE_HASH, 'sevm@1', { source: 'contract C {}', error: null });

    assert.deepEqual(store.get(CODE_HASH, 'sevm@1'), { source: 'contract C {}', error: null });
  });

  it('returns the error that was saved', () => {
    const store = createStore();

    store.save(CODE_HASH, 'sevm@1', { source: null, error: 'stack underflow' });

    assert.deepEqual(store.get(CODE_HASH, 'sevm@1'), { source: null, error: 'stack underflow' });
  });

  it('does not return the result of another decompiler version', () => {
    const store = createStore();
    store.save(CODE_HASH, 'sevm@1', { source: 'old', error: null });

    assert.equal(store.get(CODE_HASH, 'sevm@2'), undefined);
  });

  it('replaces the result of a code', () => {
    const store = createStore();
    store.save(CODE_HASH, 'sevm@1', { source: 'old', error: null });

    store.save(CODE_HASH, 'sevm@2', { source: 'new', error: null });

    assert.deepEqual(store.get(CODE_HASH, 'sevm@2'), { source: 'new', error: null });
    assert.equal(store.get(CODE_HASH, 'sevm@1'), undefined);
  });
});
