import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { initDB } from '#src/infra/db/db.js';
import { WatchlistStore } from '#src/infra/db/watchlist-store.js';
import { DEPLOYER, OTHER_DEPLOYER } from '#test/_support/fixtures/addresses.js';
import { mockLogger } from '#test/_support/mocks/logger.js';

const createStore = () => {
  const db = initDB({ path: ':memory:' }, mockLogger);
  return { db, store: new WatchlistStore(db) };
};

describe('WatchlistStore', () => {
  it('does not watch an unknown address', () => {
    const { store } = createStore();

    assert.equal(store.has(DEPLOYER), false);
    assert.deepEqual(store.list(), []);
  });

  it('watches an address right after add', () => {
    const { store } = createStore();

    const result = store.add({ address: DEPLOYER, label: 'enemy', addedBy: 'tg:1' });

    assert.equal(result.ok, true);
    assert.equal(store.has(DEPLOYER), true);
    assert.equal(store.get(DEPLOYER)?.label, 'enemy');
    assert.equal(store.get(DEPLOYER)?.addedBy, 'tg:1');
    assert.equal(store.size, 1);
  });

  it('matches addresses case-insensitively', () => {
    const { store } = createStore();

    store.add({ address: DEPLOYER.toUpperCase().replace('0X', '0x') });

    assert.equal(store.has(DEPLOYER), true);
    assert.equal(store.list()[0].address, DEPLOYER);
  });

  it('rejects an invalid address', () => {
    const { store } = createStore();

    assert.deepEqual(store.add({ address: '0x123' }), { ok: false, reason: 'invalid address' });
  });

  it('changes only the label on a second add', () => {
    const { store } = createStore();
    const listener = mock.fn();
    store.add({ address: DEPLOYER, label: 'old' });
    store.on('Changed', listener);

    const result = store.add({ address: DEPLOYER, label: 'new' });

    assert.equal(result.ok && result.isNew, false);
    assert.equal(store.get(DEPLOYER)?.label, 'new');
    assert.equal(listener.mock.callCount(), 0);
  });

  it('stops watching right after remove', () => {
    const { store } = createStore();
    store.add({ address: DEPLOYER });

    const result = store.remove(DEPLOYER);

    assert.equal(result.ok, true);
    assert.equal(store.has(DEPLOYER), false);
  });

  it('reports an address that is not on the watchlist', () => {
    const { store } = createStore();

    assert.deepEqual(store.remove(DEPLOYER), {
      ok: false,
      reason: 'address is not on the watchlist',
    });
  });

  it('emits Changed on add and on remove', () => {
    const { store } = createStore();
    const listener = mock.fn();
    store.on('Changed', listener);

    store.add({ address: DEPLOYER });
    store.remove(DEPLOYER);

    assert.deepEqual(
      listener.mock.calls.map((call) => call.arguments[0]),
      [
        { action: 'add', address: DEPLOYER },
        { action: 'remove', address: DEPLOYER },
      ],
    );
  });

  it('loads the entries of the database on creation', () => {
    const { db, store } = createStore();
    store.add({ address: DEPLOYER, label: 'enemy' });
    store.add({ address: OTHER_DEPLOYER });

    const reloaded = new WatchlistStore(db);

    assert.deepEqual(
      reloaded.list().map((it) => it.address),
      [DEPLOYER, OTHER_DEPLOYER],
    );
    assert.equal(reloaded.get(DEPLOYER)?.label, 'enemy');
  });
});
