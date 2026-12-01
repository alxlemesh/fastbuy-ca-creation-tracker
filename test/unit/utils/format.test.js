import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  escapeHtml,
  formatAge,
  formatDuration,
  formatNumber,
  formatScore,
  shortenAddress,
} from '#src/utils/format.js';
import { DEPLOYER } from '#test/_support/fixtures/addresses.js';

describe('formatScore', () => {
  it('gives 100% only for the exact 1', () => {
    assert.equal(formatScore(1), '100%');
    assert.equal(formatScore(0.99999), '99.9%');
  });

  it('gives one decimal', () => {
    assert.equal(formatScore(0.9734), '97.3%');
    assert.equal(formatScore(0), '0.0%');
  });
});

describe('formatDuration', () => {
  it('gives the two largest units', () => {
    assert.equal(formatDuration(5), '5s');
    assert.equal(formatDuration(125), '2m 5s');
    assert.equal(formatDuration(3 * 3600 + 12 * 60), '3h 12m');
    assert.equal(formatDuration(2 * 86_400 + 5 * 3600), '2d 5h');
  });

  it('gives 0s for a negative time', () => {
    assert.equal(formatDuration(-3), '0s');
  });
});

describe('escapeHtml', () => {
  it('escapes the characters that Telegram and a browser read as HTML', () => {
    assert.equal(escapeHtml('a<b>&c'), 'a&lt;b&gt;&amp;c');
  });

  it('escapes the double quote that ends an attribute value', () => {
    assert.equal(escapeHtml('a"b'), 'a&quot;b');
  });
});

describe('shortenAddress', () => {
  it('keeps the first six and the last four characters', () => {
    assert.equal(shortenAddress(DEPLOYER), '0x3add…907f');
  });
});

describe('formatAge', () => {
  it('gives the time from the block to now', () => {
    assert.equal(formatAge(1_700_000_000, 1_700_003_600_000), '1h 0m ago');
  });

  it('says that the age is unknown for the block time 0', () => {
    assert.equal(formatAge(0, 1_700_003_600_000), 'age unknown');
  });
});

describe('formatNumber', () => {
  it('separates the thousands with commas', () => {
    assert.equal(formatNumber(1234567), '1,234,567');
  });
});
