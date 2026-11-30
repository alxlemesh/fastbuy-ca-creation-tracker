import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { TrackerSettings } from '#src/app/tracker-settings.js';

/**
 * @import { TrackerSettingsValues } from '#src/app/tracker-settings.js'
 */

/** @type {TrackerSettingsValues} */
const DEFAULTS = { mode: 'watchlist', threshold: 80 };

const createStore = () => {
  /** @type {Map<string, string>} */
  const values = new Map();
  return {
    get: (/** @type {string} */ key) => values.get(key),
    set: (/** @type {string} */ key, /** @type {string} */ value) => void values.set(key, value),
  };
};

describe('TrackerSettings', () => {
  it('uses the defaults if the store is empty', () => {
    const settings = new TrackerSettings({ store: createStore(), defaults: DEFAULTS });

    assert.deepEqual(settings.values, DEFAULTS);
  });

  it('keeps the changed values between instances', () => {
    const store = createStore();
    const settings = new TrackerSettings({ store, defaults: DEFAULTS });
    settings.setMode('all');
    settings.setThreshold(95);

    const reloaded = new TrackerSettings({ store, defaults: DEFAULTS });

    assert.deepEqual(reloaded.values, { mode: 'all', threshold: 95 });
  });

  it('uses the default for a key that the store does not have', () => {
    const store = createStore();
    store.set('tracker-settings', JSON.stringify({ mode: 'all' }));

    const settings = new TrackerSettings({ store, defaults: DEFAULTS });

    assert.deepEqual(settings.values, { mode: 'all', threshold: 80 });
  });

  it('does not read a key of an earlier version', () => {
    const store = createStore();
    store.set('tracker-settings', JSON.stringify({ mode: 'all', threshold: 90, feed: true }));

    const settings = new TrackerSettings({ store, defaults: DEFAULTS });

    assert.deepEqual(settings.values, { mode: 'all', threshold: 90 });
  });

  it('rejects an unknown mode', () => {
    const settings = new TrackerSettings({ store: createStore(), defaults: DEFAULTS });

    const result = settings.setMode('everything');

    assert.equal(result.ok, false);
    assert.equal(settings.mode, 'watchlist');
  });

  it('rejects a threshold outside of 1..100', () => {
    const settings = new TrackerSettings({ store: createStore(), defaults: DEFAULTS });

    assert.equal(settings.setThreshold(0).ok, false);
    assert.equal(settings.setThreshold(101).ok, false);
    assert.equal(settings.setThreshold(Number.NaN).ok, false);
    assert.equal(settings.threshold, 80);
  });

  it('emits Changed with the new values', () => {
    const settings = new TrackerSettings({ store: createStore(), defaults: DEFAULTS });
    const listener = mock.fn();
    settings.on('Changed', listener);

    settings.setThreshold(90);

    assert.deepEqual(listener.mock.calls[0].arguments[0], { ...DEFAULTS, threshold: 90 });
  });
});
