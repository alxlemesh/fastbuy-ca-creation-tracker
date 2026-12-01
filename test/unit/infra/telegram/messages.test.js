import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  renderContractLine,
  renderContractReport,
  renderStatus,
  splitMessage,
} from '#src/infra/telegram/messages.js';
import { createTestContract } from '#test/_support/factories/creation.js';
import {
  CONTRACT_A,
  CONTRACT_B,
  DEPLOYER,
  FACTORY,
  IMPLEMENTATION,
  TX_HASH,
} from '#test/_support/fixtures/addresses.js';

/**
 * @import { ContractReport } from '#src/app/creation-tracker.js'
 * @import { Match } from '#src/app/domain/types.ts'
 * @import { RenderContext, StatusView } from '#src/infra/telegram/messages.js'
 */

const NOW = 1_700_003_600_000;

/** @type {RenderContext} */
const CONTEXT = {
  explorerUrl: 'https://bscscan.com',
  webUrl: 'http://203.0.113.5:9999',
  getLabel: (address) => (address === DEPLOYER ? 'enemy <A>' : ''),
  now: NOW,
};

/**
 * @param {Partial<ContractReport>} [overrides]
 * @returns {ContractReport}
 */
const createReport = (overrides = {}) => ({
  contract: createTestContract({ reason: 'watched' }),
  watch: {
    entry: { address: DEPLOYER, label: 'enemy <A>', addedBy: '', addedAt: 0 },
    role: 'deployer',
  },
  matches: [],
  cloneCount: 0,
  deployer: { count: 0, lastBlockTime: 0 },
  selectorCount: 0,
  ...overrides,
});

/**
 * @param {Partial<Match>} [overrides]
 * @returns {Match}
 */
const createMatch = (overrides = {}) => ({
  contract: createTestContract({ address: CONTRACT_B, blockTime: 1_700_000_000, codeSize: 1900 }),
  copies: 1,
  score: 0.973,
  identical: false,
  sameSkeleton: false,
  sharedSelectors: 9,
  totalSelectors: 11,
  ...overrides,
});

describe('renderContractReport', () => {
  it('names the watched deployer with an escaped label', () => {
    const text = renderContractReport(createReport(), CONTEXT);

    assert.match(text, /🚨 <b>enemy &lt;A&gt;<\/b> deployed a contract/);
    assert.match(text, new RegExp(`<code>${CONTRACT_A}</code>`));
    assert.match(text, /2,000 bytes · direct deploy/);
  });

  it('names a watched factory and a watched target', () => {
    const report = createReport();
    const watch = /** @type {NonNullable<ContractReport['watch']>} */ (report.watch);

    const factory = renderContractReport(
      { ...report, watch: { ...watch, role: 'factory' } },
      CONTEXT,
    );
    const target = renderContractReport(
      { ...report, watch: { ...watch, role: 'target' } },
      CONTEXT,
    );

    assert.match(factory, /🚨 Factory <b>enemy &lt;A&gt;<\/b> created a contract/);
    assert.match(target, /🚨 Contract created in a call to <b>enemy &lt;A&gt;<\/b>/);
  });

  it('gives the transaction link, the block and the block time', () => {
    const text = renderContractReport(createReport(), CONTEXT);

    assert.match(text, new RegExp(`<a href="https://bscscan.com/tx/${TX_HASH}">Transaction</a>`));
    assert.match(text, /block 100 · 2023-11-14 22:13:20 UTC/);
  });

  it('gives the number of the contract of its sender', () => {
    const text = renderContractReport(
      createReport({ deployer: { count: 3, lastBlockTime: 1_700_000_000 } }),
      CONTEXT,
    );

    assert.match(text, /contract #4 of this sender, previous 1h 0m ago/);
  });

  it('names the factory if the creator is not the sender', () => {
    const text = renderContractReport(
      createReport({
        contract: createTestContract({ creator: FACTORY, txTo: FACTORY, kind: 'create2' }),
      }),
      CONTEXT,
    );

    assert.match(text, /CREATE2/);
    assert.match(text, /🏭 Created by <a href="https:\/\/bscscan.com\/address\/0x4e59/);
    assert.doesNotMatch(text, /📨/);
  });

  it('says that the code is new if there are no matches', () => {
    assert.match(renderContractReport(createReport(), CONTEXT), /none, the code is new/);
  });

  it('renders a match with its score, age, selectors and size difference', () => {
    const text = renderContractReport(createReport({ matches: [createMatch()] }), CONTEXT);

    assert.match(text, /<b>Match to previous<\/b>/);
    assert.match(text, /▪️ <b>97.3%<\/b> — <a href=.*0x0000…00b2<\/a>/);
    assert.match(text, /1h 0m ago · selectors 9\/11 · \+100 B/);
  });

  it('marks an identical match and its copies', () => {
    const text = renderContractReport(
      createReport({
        matches: [createMatch({ score: 1, identical: true, sameSkeleton: true, copies: 3 })],
      }),
      CONTEXT,
    );

    assert.match(text, /<b>100%<\/b> identical code/);
    assert.match(text, /×3 copies/);
    assert.doesNotMatch(text, /selectors/);
  });

  it('marks a match that differs only in constants', () => {
    const text = renderContractReport(
      createReport({ matches: [createMatch({ score: 1, sameSkeleton: true })] }),
      CONTEXT,
    );

    assert.match(text, /<b>100%<\/b> same code, other constants/);
  });

  it('names the alert of a similar contract with the best score', () => {
    const text = renderContractReport(
      createReport({
        contract: createTestContract({ reason: 'similar' }),
        watch: null,
        matches: [createMatch()],
      }),
      CONTEXT,
    );

    assert.match(text, /🧬 <b>Similar contract by an unknown deployer<\/b> · 97.3% match/);
  });

  it('renders the clone count, the proxy implementation and the init code note', () => {
    const text = renderContractReport(
      createReport({
        contract: createTestContract({ proxyImpl: IMPLEMENTATION, codeKind: 'init' }),
        cloneCount: 12,
        selectorCount: 7,
      }),
      CONTEXT,
    );

    assert.match(text, /♻️ Same opcodes as 12 other recorded contracts/);
    assert.match(text, /🎯 Minimal proxy of <a href=.*0xbebe…bebe<\/a>/);
    assert.match(text, /init code only, no runtime code · 7 selectors/);
  });

  it('renders a contract added by hand without the transaction lines', () => {
    const text = renderContractReport(
      createReport({
        contract: createTestContract({
          creator: '',
          txFrom: '',
          txHash: '',
          kind: 'manual',
          reason: 'manual',
          label: 'enemy v1',
        }),
        watch: null,
      }),
      CONTEXT,
    );

    assert.match(text, /📄 <b>Contract<\/b>/);
    assert.match(text, /🏷 enemy v1/);
    assert.doesNotMatch(text, /👤|🔗/);
  });
});

describe('renderContractReport web links', () => {
  it('links a kept contract to its code and to its storage and data', () => {
    const text = renderContractReport(createReport(), CONTEXT);

    assert.match(
      text,
      new RegExp(`<a href="http://203.0.113.5:9999/contract/${CONTRACT_A}">Code</a>`),
    );
    assert.match(
      text,
      new RegExp(
        `<a href="http://203.0.113.5:9999/contract/${CONTRACT_A}#storage">Storage and data</a>`,
      ),
    );
  });

  it('links to the diff with the best match', () => {
    const text = renderContractReport(createReport({ matches: [createMatch()] }), CONTEXT);

    assert.match(
      text,
      new RegExp(
        `<a href="http://203.0.113.5:9999/diff/${CONTRACT_A}/${CONTRACT_B}">Diff with 0x0000…00b2</a>`,
      ),
    );
  });

  it('has no diff link for a contract without a match', () => {
    const text = renderContractReport(createReport(), CONTEXT);

    assert.doesNotMatch(text, /\/diff\//);
  });

  it('has no web links for a contract that is not kept: it has no page', () => {
    const report = createReport({ contract: createTestContract(), watch: null });

    const text = renderContractReport(report, CONTEXT);

    assert.doesNotMatch(text, /203\.0\.113\.5/);
  });
});

describe('renderContractLine', () => {
  it('renders the address, the age, the size, the sender and the match', () => {
    const line = renderContractLine(createTestContract({ matchScore: 0.8 }), CONTEXT);

    assert.match(line, new RegExp(`^• <code>${CONTRACT_A}</code> · 1h 0m ago · 2,000 B · by `));
    assert.match(line, /\(<b>enemy &lt;A&gt;<\/b>\) · match 80.0%$/);
  });

  it('has no age for a contract added by hand', () => {
    const line = renderContractLine(
      createTestContract({ blockTime: 0, txFrom: '', kind: 'manual' }),
      CONTEXT,
    );

    assert.equal(line, `• <code>${CONTRACT_A}</code> · 2,000 B`);
  });
});

describe('renderStatus', () => {
  /** @type {StatusView} */
  const view = {
    settings: { mode: 'all', threshold: 80 },
    follower: {
      head: 105,
      cursor: 100,
      failures: 0,
      lastError: undefined,
      lastScanAt: NOW,
      partialBlocks: 0,
      rescanning: false,
    },
    trace: { enabled: true, reason: '' },
    watchCount: 2,
    referenceCodeCount: 3,
    counts: { total: 1500, kept: 10 },
    startedAt: NOW - 3_600_000,
  };

  it('renders the settings, the scan position and the counters', () => {
    const text = renderStatus(view, NOW);

    assert.match(text, /Mode: <b>all<\/b> · alert from 80% match\n/);
    assert.match(text, /Blocks: scanned 100 · lag 5/);
    assert.match(text, /Inner creations \(CREATE\/CREATE2\): on/);
    assert.match(text, /Watchlist: 2 addresses/);
    assert.match(text, /Contracts: 10 with 3 different codes — new code is compared with them/);
    assert.match(text, /All recorded creations: 1,500/);
    assert.match(text, /Uptime: 1h 0m/);
    assert.match(text, /Node: OK/);
  });

  it('renders the reason of a disabled trace and the node failures', () => {
    const text = renderStatus(
      {
        ...view,
        trace: { enabled: false, reason: 'TRACE=off' },
        follower: {
          ...view.follower,
          failures: 4,
          lastError: 'timeout <1s>',
          partialBlocks: 7,
          rescanning: true,
        },
      },
      NOW,
    );

    assert.match(text, /off — TRACE=off/);
    assert.match(text, /⚠️ Node: 4 failures in a row — timeout &lt;1s&gt;/);
    assert.match(text, /The node could not trace 7 blocks/);
    assert.match(text, /A rescan is in progress/);
  });

  it('says that no block is scanned before the first scan', () => {
    const text = renderStatus(
      { ...view, follower: { ...view.follower, head: undefined, cursor: undefined } },
      NOW,
    );

    assert.match(text, /Blocks: no block is scanned yet/);
  });
});

describe('splitMessage', () => {
  it('returns a short text as one message', () => {
    assert.deepEqual(splitMessage('a\nb', 10), ['a\nb']);
  });

  it('splits a long text at line ends', () => {
    assert.deepEqual(splitMessage('aaaa\nbbbb\ncccc', 9), ['aaaa\nbbbb', 'cccc']);
  });

  it('keeps a line that is longer than the limit as one message', () => {
    assert.deepEqual(splitMessage('aaaaaaaaaaaa\nb', 5), ['aaaaaaaaaaaa', 'b']);
  });
});
