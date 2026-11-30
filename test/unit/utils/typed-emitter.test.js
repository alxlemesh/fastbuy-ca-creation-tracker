import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import TypedEmitter from '#src/utils/typed-emitter.js';

/** @extends {TypedEmitter<{ Tick: [], Other: [] }>} */
class Source extends TypedEmitter {
  unwatch = mock.fn();
  watch = mock.fn(() => this.unwatch);

  constructor() {
    super();
    this.watchWhileListened('Tick', this.watch);
  }
}

describe('TypedEmitter.watchWhileListened', () => {
  it('watches from the first listener of the event only', () => {
    const source = new Source();

    source.on('Other', () => {});
    assert.equal(source.watch.mock.callCount(), 0);

    source.on('Tick', () => {});
    source.on('Tick', () => {});
    assert.equal(source.watch.mock.callCount(), 1);
  });

  it('unwatches when the last listener leaves and watches again for a new one', () => {
    const source = new Source();
    const first = () => {};
    const second = () => {};
    source.on('Tick', first);
    source.on('Tick', second);

    source.off('Tick', first);
    assert.equal(source.unwatch.mock.callCount(), 0);
    source.off('Tick', second);
    assert.equal(source.unwatch.mock.callCount(), 1);

    source.on('Tick', first);
    assert.equal(source.watch.mock.callCount(), 2);
  });

  it('unwatches on removeAllListeners', () => {
    const source = new Source();
    source.on('Tick', () => {});

    source.removeAllListeners();

    assert.equal(source.unwatch.mock.callCount(), 1);
  });
});
