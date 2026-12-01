/* eslint-disable camelcase */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildContractKeyboard,
  buildContractListScreen,
  buildMainScreen,
  buildPromptScreen,
  buildRemoveConfirmScreen,
  buildRescanScreen,
  buildSettingsScreen,
  buildWatchEntryScreen,
  buildWatchlistScreen,
  PAGE_SIZE,
} from '#src/infra/telegram/screens.js';
import { createTestContract } from '#test/_support/factories/creation.js';
import { CONTRACT_A, DEPLOYER, FACTORY } from '#test/_support/fixtures/addresses.js';

/**
 * @import { ContractReport } from '#src/app/creation-tracker.js'
 * @import { Address, WatchEntry } from '#src/app/domain/types.ts'
 * @import { RenderContext } from '#src/infra/telegram/messages.js'
 * @import { Screen, WatchItem } from '#src/infra/telegram/screens.js'
 */

const NOW = 1_700_003_600_000;

/** @type {RenderContext} */
const CONTEXT = {
  explorerUrl: 'https://bscscan.com',
  webUrl: 'http://127.0.0.1:9999',
  getLabel: () => '',
  now: NOW,
};

/** @type {WatchEntry} */
const ENTRY = { address: DEPLOYER, label: 'enemy <A>', addedBy: 'tg:7', addedAt: 1_700_000_000 };

/**
 * @param {Partial<WatchItem>} [overrides]
 * @returns {WatchItem}
 */
const createItem = (overrides = {}) => ({
  entry: ENTRY,
  contractCount: 2,
  lastBlockTime: 1_700_000_000,
  ...overrides,
});

/**
 * @param {number} index
 * @returns {Address}
 */
const addressOf = (index) => /** @type {Address} */ (`0x${index.toString(16).padStart(40, '0')}`);

/**
 * @param {Partial<ContractReport>} [overrides]
 * @returns {ContractReport}
 */
const createReport = (overrides = {}) => ({
  contract: createTestContract(),
  watch: null,
  matches: [],
  cloneCount: 0,
  deployer: { count: 0, lastBlockTime: 0 },
  selectorCount: 0,
  ...overrides,
});

/**
 * @param {Pick<Screen, 'keyboard'> | {keyboard: Screen['keyboard']}} screen
 * @returns {string[]} callback data of all the buttons, row by row
 */
const callbacksOf = ({ keyboard }) =>
  (keyboard?.inline_keyboard ?? []).flat().map((it) => it.callback_data ?? '');

/**
 * @param {Screen} screen
 * @returns {string[]} texts of all the buttons
 */
const labelsOf = ({ keyboard }) => (keyboard?.inline_keyboard ?? []).flat().map((it) => it.text);

describe('buildMainScreen', () => {
  const screen = buildMainScreen({
    settings: { mode: 'all', threshold: 80 },
    watchCount: 3,
    contractCount: 5,
    trace: { enabled: false, reason: 'the node has no <debug> API' },
  });

  it('shows the settings and the trace state', () => {
    assert.match(screen.text, /Mode: <b>all<\/b> · alert from 80% match\n/);
    assert.match(screen.text, /off — the node has no &lt;debug&gt; API/);
  });

  it('gives a button for each part of the bot', () => {
    assert.deepEqual(callbacksOf(screen), ['wl:0', 'cl:0', 'ci', 'st', 'ss', 'fin']);
  });

  it('has one list of contracts with its count and no buttons to add', () => {
    assert.deepEqual(labelsOf(screen).slice(0, 2), ['👁 Watchlist (3)', '🗂 Contracts (5)']);
    assert.equal(
      labelsOf(screen).some((it) => it.startsWith('➕') || it.includes('Reference')),
      false,
    );
  });
});

describe('buildPromptScreen', () => {
  it('shows the question with a cancel button that opens the given screen', () => {
    const screen = buildPromptScreen('Send the address.', 'wl:0');

    assert.equal(screen.text, 'Send the address.');
    assert.deepEqual(labelsOf(screen), ['✖️ Cancel']);
    assert.deepEqual(callbacksOf(screen), ['wl:0']);
  });
});

describe('buildWatchlistScreen', () => {
  it('tells that the watchlist is empty and offers to add an address', () => {
    const screen = buildWatchlistScreen([], 0, CONTEXT);

    assert.match(screen.text, /The watchlist is empty/);
    assert.deepEqual(callbacksOf(screen), ['wa', 'm']);
  });

  it('lists each address with its label, statistics and a button', () => {
    const screen = buildWatchlistScreen(
      [
        createItem(),
        createItem({
          entry: { ...ENTRY, address: FACTORY, label: '' },
          contractCount: 0,
          lastBlockTime: 0,
        }),
      ],
      0,
      CONTEXT,
    );

    assert.match(screen.text, /<b>Watchlist \(2\)<\/b>/);
    assert.match(screen.text, new RegExp(`1. <b>enemy &lt;A&gt;</b> <code>${DEPLOYER}</code>`));
    assert.match(screen.text, /2 contracts, last 1h 0m ago/);
    assert.match(screen.text, /no contracts yet/);
    assert.deepEqual(labelsOf(screen).slice(0, 2), ['enemy <A>', '0x4e59…956c']);
    assert.deepEqual(callbacksOf(screen).slice(0, 2), [`w:${DEPLOYER}`, `w:${FACTORY}`]);
  });

  it('splits a long watchlist into pages', () => {
    const items = Array.from({ length: PAGE_SIZE + 3 }, (_, i) =>
      createItem({ entry: { ...ENTRY, address: addressOf(i + 1) } }),
    );

    const first = buildWatchlistScreen(items, 0, CONTEXT);
    const second = buildWatchlistScreen(items, 1, CONTEXT);

    assert.equal(callbacksOf(first).filter((it) => it.startsWith('w:')).length, PAGE_SIZE);
    assert.ok(callbacksOf(first).includes('wl:1'));
    assert.equal(callbacksOf(second).filter((it) => it.startsWith('w:')).length, 3);
    assert.ok(callbacksOf(second).includes('wl:0'));
    assert.match(second.text, /^9\. /m);
  });
});

describe('buildWatchEntryScreen', () => {
  it('shows the address and gives the actions of the entry', () => {
    const screen = buildWatchEntryScreen(createItem(), CONTEXT);

    assert.match(screen.text, /👁 <b>enemy &lt;A&gt;<\/b>/);
    assert.match(screen.text, new RegExp(`<code>${DEPLOYER}</code>`));
    assert.match(screen.text, /On the watchlist for 1h 0m/);
    assert.match(screen.text, /Contracts: 2, last 1h 0m ago/);
    assert.deepEqual(callbacksOf(screen), [
      `wc:${DEPLOYER}:0`,
      `wn:${DEPLOYER}`,
      'rs',
      `wq:${DEPLOYER}`,
      'wl:0',
      'm',
    ]);
  });
});

describe('buildRemoveConfirmScreen', () => {
  it('offers to keep or to remove the contracts of the address', () => {
    const screen = buildRemoveConfirmScreen(createItem());

    assert.match(screen.text, /Remove <b>enemy &lt;A&gt;<\/b> from the watchlist\?/);
    assert.match(screen.text, /Its 2 contracts can stay/);
    assert.deepEqual(callbacksOf(screen), [`wr:${DEPLOYER}`, `wx:${DEPLOYER}`, `w:${DEPLOYER}`]);
  });

  it('asks only for the removal of an address without contracts', () => {
    const screen = buildRemoveConfirmScreen(createItem({ contractCount: 0 }));

    assert.match(screen.text, /It has no recorded contracts/);
    assert.deepEqual(callbacksOf(screen), [`wr:${DEPLOYER}`, `w:${DEPLOYER}`]);
  });
});

describe('buildContractListScreen', () => {
  const footer = [{ text: '🏠 Menu', callback_data: 'm' }];

  it('shows the empty text for no contracts', () => {
    const screen = buildContractListScreen(
      { title: 'Title', emptyText: 'Nothing yet.', contracts: [], page: 0, action: 'cl', footer },
      CONTEXT,
    );

    assert.equal(screen.text, 'Title\n\nNothing yet.');
    assert.deepEqual(callbacksOf(screen), ['m']);
  });

  it('gives a line and a button for each contract', () => {
    const screen = buildContractListScreen(
      {
        title: 'Title',
        emptyText: '',
        contracts: [createTestContract(), createTestContract({ address: FACTORY, label: 'v1' })],
        page: 0,
        action: 'cl',
        footer,
      },
      CONTEXT,
    );

    assert.match(screen.text, new RegExp(`• <code>${CONTRACT_A}</code>`));
    assert.deepEqual(labelsOf(screen).slice(0, 2), ['0x0000…00a1', 'v1']);
    assert.deepEqual(callbacksOf(screen), [`c:${CONTRACT_A}`, `c:${FACTORY}`, 'm']);
  });

  it('shows one page and the button of the next page for one contract more', () => {
    const contracts = Array.from({ length: PAGE_SIZE + 1 }, (_, i) =>
      createTestContract({ address: addressOf(i + 1) }),
    );

    const screen = buildContractListScreen(
      { title: 'T', emptyText: '', contracts, page: 1, action: 'wc', argument: DEPLOYER, footer },
      CONTEXT,
    );

    assert.equal(callbacksOf(screen).filter((it) => it.startsWith('c:')).length, PAGE_SIZE);
    assert.ok(callbacksOf(screen).includes(`wc:${DEPLOYER}:0`));
    assert.ok(callbacksOf(screen).includes(`wc:${DEPLOYER}:2`));
  });
});

describe('buildContractKeyboard', () => {
  const kept = createTestContract({ reason: 'similar' });

  it('offers to add a contract that is not kept and to watch its deployer', () => {
    const keyboard = buildContractKeyboard(createReport(), { flag: 'n', isSenderWatched: false });

    assert.deepEqual(callbacksOf({ keyboard }), [
      `ra:${CONTRACT_A}:n`,
      `cw:${CONTRACT_A}:n`,
      'cl:0',
      'm',
    ]);
  });

  it('offers to remove a similar contract and to watch its deployer in an alert', () => {
    const keyboard = buildContractKeyboard(createReport({ contract: kept }), {
      flag: 'a',
      isSenderWatched: false,
    });

    assert.deepEqual(callbacksOf({ keyboard }), [`rr:${CONTRACT_A}:a`, `cw:${CONTRACT_A}:a`]);
  });

  it('gives no buttons to an alert of a watched deployer', () => {
    const keyboard = buildContractKeyboard(
      createReport({
        contract: createTestContract({ reason: 'watched' }),
        watch: { entry: ENTRY, role: 'deployer' },
      }),
      { flag: 'a', isSenderWatched: true },
    );

    assert.equal(keyboard, undefined);
  });

  it('offers to remove a kept contract in a card of the menu, of a watched deployer too', () => {
    const keyboard = buildContractKeyboard(
      createReport({
        contract: createTestContract({ reason: 'watched' }),
        watch: { entry: ENTRY, role: 'deployer' },
      }),
      { flag: 'n', isSenderWatched: true },
    );

    assert.deepEqual(callbacksOf({ keyboard }), [
      `rr:${CONTRACT_A}:n`,
      `w:${DEPLOYER}`,
      'cl:0',
      'm',
    ]);
  });

  it('has no deployer button for a contract with an unknown deployer', () => {
    const keyboard = buildContractKeyboard(
      createReport({ contract: createTestContract({ txFrom: '', reason: 'manual' }) }),
      { flag: 'n', isSenderWatched: false },
    );

    assert.deepEqual(callbacksOf({ keyboard }), [`rr:${CONTRACT_A}:n`, 'cl:0', 'm']);
  });
});

describe('buildSettingsScreen', () => {
  it('marks the current mode and threshold', () => {
    const screen = buildSettingsScreen(
      { mode: 'watchlist', threshold: 80 },
      { enabled: true, reason: '' },
    );

    assert.deepEqual(
      labelsOf(screen).filter((it) => it.startsWith('✅')),
      ['✅ Watchlist only', '✅ 80%'],
    );
    assert.deepEqual(callbacksOf(screen), [
      'sm:watchlist',
      'sm:all',
      'sh:70',
      'sh:80',
      'sh:90',
      'sh:95',
      'shp',
      'rs',
      'm',
    ]);
  });

  it('marks a threshold that is not one of the offered levels', () => {
    const screen = buildSettingsScreen(
      { mode: 'all', threshold: 85 },
      { enabled: true, reason: '' },
    );

    assert.deepEqual(
      labelsOf(screen).filter((it) => it.startsWith('✅')),
      ['✅ All creations', '✅ 85%'],
    );
  });

  it('warns about the mode all on a node without the trace API', () => {
    const withTrace = buildSettingsScreen(
      { mode: 'all', threshold: 80 },
      { enabled: true, reason: '' },
    );
    const withoutTrace = buildSettingsScreen(
      { mode: 'all', threshold: 80 },
      { enabled: false, reason: 'TRACE=off' },
    );

    assert.doesNotMatch(withTrace.text, /no trace API/);
    assert.match(withoutTrace.text, /The node has no trace API/);
  });
});

describe('buildRescanScreen', () => {
  it('offers only the block counts within the limit', () => {
    assert.deepEqual(callbacksOf(buildRescanScreen(50_000)), [
      'rn:1000',
      'rn:5000',
      'rn:20000',
      'rnp',
      'st',
      'm',
    ]);
    assert.deepEqual(callbacksOf(buildRescanScreen(5000)), [
      'rn:1000',
      'rn:5000',
      'rnp',
      'st',
      'm',
    ]);
  });
});
