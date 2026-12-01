import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  describeWord,
  renderContractPage,
  renderDiffPage,
  renderIndexPage,
  renderMessagePage,
} from '#src/infra/web/pages.js';
import { createTestContract } from '#test/_support/factories/creation.js';
import { createTestContractView, createTestDiffView } from '#test/_support/factories/views.js';
import { CONTRACT_A, CONTRACT_B, DEPLOYER, TX_HASH } from '#test/_support/fixtures/addresses.js';

/**
 * @import { Hex } from '#src/app/domain/types.ts'
 * @import { PageContext } from '#src/infra/web/pages.js'
 */

/** @type {PageContext} */
const CONTEXT = { explorerUrl: 'https://bscscan.com', now: 1_700_003_600_000 };

/**
 * @param {number | bigint} value
 * @returns {Hex} 32-byte word
 */
const toWord = (value) => `0x${value.toString(16).padStart(64, '0')}`;

/** Solidity short string `USDT`: the bytes at the start of the word, twice the length at its end. */
const USDT_WORD = /** @type {Hex} */ (`0x${'55534454'.padEnd(62, '0')}08`);

describe('describeWord', () => {
  it('reads a small value as a number', () => {
    assert.deepEqual(describeWord(toWord(1000)), { kind: 'number', text: '1,000' });
    assert.deepEqual(describeWord(toWord(0)), { kind: 'number', text: '0' });
  });

  it('reads a value of 20 bytes as an address', () => {
    assert.deepEqual(describeWord(toWord(BigInt(DEPLOYER))), {
      kind: 'address',
      address: DEPLOYER,
    });
  });

  it('reads a Solidity short string as a text', () => {
    assert.deepEqual(describeWord(USDT_WORD), { kind: 'string', text: 'USDT' });
  });

  it('reads a large value that is not an address as a number', () => {
    // 10^27: a token supply with 18 decimals
    assert.deepEqual(describeWord(toWord(10n ** 27n)), {
      kind: 'number',
      text: '1,000,000,000,000,000,000,000,000,000',
    });
  });

  it('gives no reading for a value that fills the word', () => {
    assert.equal(describeWord(`0x${'ab'.repeat(32)}`), null);
  });

  it('gives no reading for a word shorter than 32 bytes', () => {
    assert.equal(describeWord('0xaabb'), null);
  });
});

describe('renderContractPage', () => {
  it('shows the address with a link to the explorer and the creation transaction', () => {
    const html = renderContractPage(createTestContractView(), CONTEXT);

    assert.match(html, new RegExp(`<code>${CONTRACT_A}</code>`));
    assert.match(html, new RegExp(`href="https://bscscan.com/address/${CONTRACT_A}"`));
    assert.match(html, new RegExp(`href="https://bscscan.com/tx/${TX_HASH}"`));
  });

  it('shows the decompiled source with its HTML characters escaped', () => {
    const view = createTestContractView({
      decompilation: { source: 'emit Log("<script>alert(1)</script>");', error: null },
    });

    const html = renderContractPage(view, CONTEXT);

    assert.match(html, /emit Log\(&quot;&lt;script&gt;alert\(1\)&lt;\/script&gt;&quot;\);/);
    assert.doesNotMatch(html, /<script>/);
  });

  it('shows the error of the decompiler and opens the opcode list in its place', () => {
    const view = createTestContractView({
      decompilation: { source: null, error: 'stack <underflow>' },
    });

    const html = renderContractPage(view, CONTEXT);

    assert.match(html, /stack &lt;underflow&gt;/);
    assert.match(html, /<details open>\s*<summary>Opcodes/);
  });

  it('lists each opcode with its offset and data', () => {
    const html = renderContractPage(createTestContractView(), CONTEXT);

    assert.match(html, /0002 {2}PUSH1 0x02\n0004 {2}ADD/);
  });

  it('says that the code is not stored for a contract without code', () => {
    const view = createTestContractView({
      contract: createTestContract(),
      code: null,
      disassembly: null,
      decompilation: null,
    });

    const html = renderContractPage(view, CONTEXT);

    assert.match(html, /The code of this contract is not stored/);
  });

  it('links to the diff with the best match at creation', () => {
    const view = createTestContractView({
      contract: createTestContract({
        reason: 'similar',
        matchAddress: CONTRACT_B,
        matchScore: 0.873,
      }),
      match: createTestContract({ address: CONTRACT_B }),
    });

    const html = renderContractPage(view, CONTEXT);

    assert.match(html, new RegExp(`href="/diff/${CONTRACT_A}/${CONTRACT_B}"`));
    assert.match(html, /87\.3%/);
  });

  it('says that the creation was not recorded for a contract without a creation record', () => {
    const html = renderContractPage(createTestContractView(), CONTEXT);

    assert.match(html, /The creation of this contract was not recorded/);
  });

  it('says that the node did not trace the transaction if the storage is not known', () => {
    const view = createTestContractView({
      creation: { initCode: '0x6080', txInput: '0x6080', storage: null },
    });

    const html = renderContractPage(view, CONTEXT);

    assert.match(html, /The node did not trace the creation transaction/);
  });

  it('shows each slot with its value at creation and now, and marks a value that changed', () => {
    const view = createTestContractView({
      creation: { initCode: '0x6080', txInput: '0x6080', storage: [] },
      storage: {
        slots: [
          { slot: toWord(0), atCreation: toWord(1000), current: toWord(1000) },
          { slot: toWord(5), atCreation: toWord(7), current: toWord(8) },
        ],
        total: 2,
      },
    });

    const html = renderContractPage(view, CONTEXT);

    const rows = html.match(/<tr[^>]*>\s*<td><code>0x[05]<\/code>[\s\S]*?<\/tr>/g) ?? [];
    assert.equal(rows.length, 2);
    assert.doesNotMatch(rows[0], /class="changed"/);
    assert.match(rows[0], /1,000/);
    assert.match(rows[1], /class="changed"/);
    assert.match(rows[1], new RegExp(toWord(8)));
  });

  it('says that the current values are not known if the node did not answer', () => {
    const view = createTestContractView({
      creation: { initCode: '0x6080', txInput: '0x6080', storage: [] },
      storage: { slots: [{ slot: toWord(0), atCreation: toWord(1), current: null }], total: 1 },
    });

    const html = renderContractPage(view, CONTEXT);

    assert.match(html, /The node did not answer/);
  });

  it('says how many slots are shown if the creation wrote more than the page holds', () => {
    const view = createTestContractView({
      creation: { initCode: '0x6080', txInput: '0x6080', storage: [] },
      storage: {
        slots: [{ slot: toWord(0), atCreation: toWord(1), current: toWord(1) }],
        total: 300,
      },
    });

    const html = renderContractPage(view, CONTEXT);

    assert.match(html, /first 1 of 300 slots/);
  });

  it('says that the creation wrote no slot for an empty storage', () => {
    const view = createTestContractView({
      creation: { initCode: '0x6080', txInput: '0x6080', storage: [] },
      storage: { slots: [], total: 0 },
    });

    const html = renderContractPage(view, CONTEXT);

    assert.match(html, /wrote no storage slot/);
  });

  it('shows the constructor arguments as words with their reading', () => {
    const view = createTestContractView({
      creation: { initCode: '0x6080', txInput: '0x6080', storage: null },
      constructorArgs: /** @type {Hex} */ (`${toWord(1000)}${toWord(BigInt(DEPLOYER)).slice(2)}`),
    });

    const html = renderContractPage(view, CONTEXT);

    assert.match(html, new RegExp(toWord(1000)));
    assert.match(html, /1,000/);
    assert.match(html, new RegExp(`href="https://bscscan.com/address/${DEPLOYER}"`));
  });

  it('says that the transaction input is the init code for a direct deploy', () => {
    const view = createTestContractView({
      creation: { initCode: '0x6080aa', txInput: '0x6080aa', storage: null },
    });

    const html = renderContractPage(view, CONTEXT);

    assert.match(html, /The input of the transaction is the init code/);
  });

  it('shows the selector and the bytes of a transaction input that is a call', () => {
    const view = createTestContractView({
      creation: { initCode: '0x6080aa', txInput: '0xdeadbeef0011', storage: null },
    });

    const html = renderContractPage(view, CONTEXT);

    assert.match(html, /<code>0xdeadbeef<\/code>/);
    assert.match(html, /0xdeadbeef0011/);
  });
});

describe('renderDiffPage', () => {
  it('shows both contracts with links to their pages and the score', () => {
    const html = renderDiffPage(createTestDiffView(), CONTEXT);

    assert.match(html, new RegExp(`href="/contract/${CONTRACT_A}"`));
    assert.match(html, new RegExp(`href="/contract/${CONTRACT_B}"`));
    assert.match(html, /75\.0%/);
    assert.match(html, /3 of 4 selectors/);
  });

  it('shows an added line with a plus and the offset of the contract side', () => {
    const html = renderDiffPage(createTestDiffView(), CONTEXT);

    const row =
      '<div class="r add"><span class="g"></span><span class="g">0001</span>' +
      '<span class="s">+</span><span class="t">STOP</span></div>';
    assert.ok(html.includes(row));
  });

  it('shows a removed line with a minus and the offset of the base side', () => {
    const view = createTestDiffView({
      opcodes: {
        ok: true,
        a: [{ label: '0000', text: 'STOP' }],
        b: [],
        items: [{ kind: 'removed', a: 0, b: null }],
        stats: { same: 0, changed: 0, removed: 1, added: 0 },
      },
    });

    const html = renderDiffPage(view, CONTEXT);

    const row =
      '<div class="r del"><span class="g">0000</span><span class="g"></span>' +
      '<span class="s">−</span><span class="t">STOP</span></div>';
    assert.ok(html.includes(row));
  });

  it('shows both texts of a changed line', () => {
    const view = createTestDiffView({
      opcodes: {
        ok: true,
        a: [{ label: '0000', text: 'PUSH1 0x02' }],
        b: [{ label: '0000', text: 'PUSH1 0x03' }],
        items: [{ kind: 'changed', a: 0, b: 0 }],
        stats: { same: 0, changed: 1, removed: 0, added: 0 },
      },
    });

    const html = renderDiffPage(view, CONTEXT);

    assert.match(
      html,
      /class="r chg">.*PUSH1 0x02<\/span><\/div>\s*<div class="r chg">.*PUSH1 0x03/,
    );
  });

  it('shows the number of the equal lines that a skip hides', () => {
    const view = createTestDiffView({
      opcodes: {
        ok: true,
        a: [{ label: '0000', text: 'ADD' }],
        b: [
          { label: '0000', text: 'ADD' },
          { label: '0001', text: 'STOP' },
        ],
        items: [
          { kind: 'skip', count: 1 },
          { kind: 'added', a: null, b: 1 },
        ],
        stats: { same: 1, changed: 0, removed: 0, added: 1 },
      },
    });

    const html = renderDiffPage(view, CONTEXT);

    assert.match(html, /class="r skip">⋯ 1 equal line</);
  });

  it('says that there is no difference for equal sides', () => {
    const html = renderDiffPage(createTestDiffView(), CONTEXT);

    assert.match(html, /No difference/);
  });

  it('shows the reason in the place of a diff that could not be made', () => {
    const view = createTestDiffView({
      source: { ok: false, reason: 'the decompiler could not read <0x1>' },
    });

    const html = renderDiffPage(view, CONTEXT);

    assert.match(html, /the decompiler could not read &lt;0x1&gt;/);
  });

  it('escapes the HTML characters of a diff line', () => {
    const view = createTestDiffView({
      source: {
        ok: true,
        a: [],
        b: [{ label: '1', text: 'x = "<b>";' }],
        items: [{ kind: 'added', a: null, b: 0 }],
        stats: { same: 0, changed: 0, removed: 0, added: 1 },
      },
    });

    const html = renderDiffPage(view, CONTEXT);

    assert.match(html, /x = &quot;&lt;b&gt;&quot;;/);
  });
});

describe('renderIndexPage', () => {
  it('lists the contracts with links to their pages and to the diff with their match', () => {
    const contracts = [
      createTestContract({ reason: 'similar', matchAddress: CONTRACT_B, matchScore: 0.9 }),
      createTestContract({ address: CONTRACT_B, reason: 'watched' }),
    ];

    const html = renderIndexPage({ contracts, total: 2, page: 1, pageSize: 50 }, CONTEXT);

    assert.match(html, new RegExp(`href="/contract/${CONTRACT_A}"`));
    assert.match(html, new RegExp(`href="/contract/${CONTRACT_B}"`));
    assert.match(html, new RegExp(`href="/diff/${CONTRACT_A}/${CONTRACT_B}"`));
    assert.equal(html.match(/href="\/diff\//g)?.length, 1);
  });

  it('escapes the label of a contract', () => {
    const contracts = [createTestContract({ reason: 'manual', label: '<b>router</b>' })];

    const html = renderIndexPage({ contracts, total: 1, page: 1, pageSize: 50 }, CONTEXT);

    assert.match(html, /&lt;b&gt;router&lt;\/b&gt;/);
  });

  it('links to the next and the previous page', () => {
    const contracts = [createTestContract({ reason: 'watched' })];

    const html = renderIndexPage({ contracts, total: 120, page: 2, pageSize: 50 }, CONTEXT);

    assert.match(html, /href="\/\?page=1"/);
    assert.match(html, /href="\/\?page=3"/);
  });

  it('has no page links if all the contracts are on one page', () => {
    const contracts = [createTestContract({ reason: 'watched' })];

    const html = renderIndexPage({ contracts, total: 1, page: 1, pageSize: 50 }, CONTEXT);

    assert.doesNotMatch(html, /\?page=/);
  });

  it('says that there are no contracts for an empty list', () => {
    const html = renderIndexPage({ contracts: [], total: 0, page: 1, pageSize: 50 }, CONTEXT);

    assert.match(html, /No contracts yet/);
  });
});

describe('renderMessagePage', () => {
  it('shows the title and the escaped message', () => {
    const html = renderMessagePage({ title: 'Not found', message: 'no <page>' });

    assert.match(html, /<h1>Not found<\/h1>/);
    assert.match(html, /no &lt;page&gt;/);
  });
});
