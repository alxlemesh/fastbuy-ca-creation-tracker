import { splitWords } from '#src/app/domain/constructor-args.js';
import { isVariableSlot, readWordAsAddress } from '#src/app/domain/storage-layout.js';
import {
  escapeHtml,
  formatAge,
  formatNumber,
  formatScore,
  shortenAddress,
} from '#src/utils/format.js';
import { STYLES } from './styles.js';

/**
 * @import { ContractView, DiffLine, DiffSection, DiffView, StorageRow, StorageView } from '#src/app/contract-explorer.js'
 * @import { Address, Contract, DiffItem, Hex, SlotLabel, StorageSlot } from '#src/app/domain/types.ts'
 */

/**
 * What the pages need to know outside of their data.
 * @typedef {Object} PageContext
 * @property {string} explorerUrl block explorer base URL without the last slash
 * @property {number} now         current time, ms
 */

/**
 * What a 32-byte word can mean.
 * @typedef {{ kind: 'number', text: string } | { kind: 'address', address: Address } | { kind: 'string', text: string }} WordReading
 */

const WORD_HEX_LENGTH = 64;

const KIND_TEXT = {
  direct: 'direct deploy',
  create: 'CREATE',
  create2: 'CREATE2',
  manual: 'added by hand',
};

const REASON_TEXT = {
  watched: 'a watched address is a party of its creation',
  similar: 'its code matched a kept contract',
  manual: 'the operator added it',
};

/**
 * Reads a word as a Solidity short string: the bytes at the start of the word and twice their
 * number in the last byte.
 * @param {string} body 64 hex characters
 * @returns {string | null} null if the word is not a short string of printable ASCII
 */
const readShortString = (body) => {
  const doubleLength = parseInt(body.slice(-2), 16);
  const length = doubleLength / 2;
  if (doubleLength === 0 || doubleLength % 2 !== 0 || length > 31) return null;
  if (/[^0]/.test(body.slice(length * 2, -2))) return null;
  const text = Buffer.from(body.slice(0, length * 2), 'hex').toString('latin1');
  return /^[\x20-\x7e]+$/.test(text) ? text : null;
};

/**
 * Guesses what a 32-byte word holds. The word has no type, so the reading is a hint.
 * @param {Hex} word
 * @returns {WordReading | null} null if the word has no plain reading
 */
export const describeWord = (word) => {
  const body = word.slice(2);
  if (body.length !== WORD_HEX_LENGTH) return null;
  const text = readShortString(body);
  if (text !== null) return { kind: 'string', text };
  const address = readWordAsAddress(word);
  if (address) return { kind: 'address', address };
  // a value longer than an address has no plain reading
  return /^0{24}/.test(body)
    ? { kind: 'number', text: BigInt(word).toLocaleString('en-US') }
    : null;
};

/** @param {number} count */
const pluralize = (count, /** @type {string} */ noun) =>
  `${formatNumber(count)} ${noun}${count === 1 ? '' : 's'}`;

/** @param {Hex} hex */
const countBytes = (hex) => (hex.length - 2) / 2;

/**
 * @param {Object} param
 * @param {string} param.title
 * @param {string} param.body trusted HTML
 */
const renderLayout = ({ title, body }) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
<style>${STYLES}</style>
</head>
<body>
<header class="top"><a href="/">CA tracker</a></header>
<main>
${body}
</main>
</body>
</html>
`;

/**
 * @param {string} address
 * @param {PageContext} context
 * @param {string} [text] not set: the short address
 */
const linkToExplorer = (address, { explorerUrl }, text = shortenAddress(address)) =>
  `<a href="${explorerUrl}/address/${escapeHtml(address)}" rel="noreferrer">${escapeHtml(text)}</a>`;

/** @param {string} address */
const linkToContract = (address, text = shortenAddress(address)) =>
  `<a href="/contract/${escapeHtml(address)}">${escapeHtml(text)}</a>`;

/**
 * @param {Hex} word
 * @param {PageContext} context
 * @returns {string} '' if the word has no plain reading
 */
const renderReading = (word, context) => {
  const reading = describeWord(word);
  if (!reading) return '';
  if (reading.kind === 'address') {
    return `<span class="reading">address ${linkToExplorer(reading.address, context)}</span>`;
  }
  const text = reading.kind === 'string' ? `"${reading.text}"` : reading.text;
  return `<span class="reading">${escapeHtml(text)}</span>`;
};

/**
 * @param {string} summary
 * @param {string} text
 * @param {Object} [param]
 * @param {boolean} [param.isOpen]
 * @param {boolean} [param.wraps] the text is one long line
 */
const renderFold = (summary, text, { isOpen = false, wraps = false } = {}) =>
  `<details${isOpen ? ' open' : ''}>
<summary>${escapeHtml(summary)}</summary>
<pre${wraps ? ' class="wrap"' : ''}>${escapeHtml(text)}</pre>
</details>`;

/**
 * @param {Contract} contract
 * @param {PageContext} context
 * @returns {[name: string, html: string][]} facts about the creation of the contract
 */
const listCreationFacts = (contract, context) => {
  /** @type {[string, string][]} */
  const facts = [];
  if (contract.txFrom) {
    facts.push(['Sender', linkToExplorer(contract.txFrom, context, contract.txFrom)]);
  }
  if (contract.creator && contract.creator !== contract.txFrom) {
    facts.push(['Created by', linkToExplorer(contract.creator, context, contract.creator)]);
  }
  if (contract.txTo && contract.txTo !== contract.creator) {
    facts.push(['Transaction to', linkToExplorer(contract.txTo, context, contract.txTo)]);
  }
  if (contract.txHash) {
    const time = new Date(contract.blockTime * 1000).toISOString().slice(0, 19).replace('T', ' ');
    facts.push([
      'Transaction',
      `<a href="${context.explorerUrl}/tx/${escapeHtml(contract.txHash)}" rel="noreferrer">` +
        `${escapeHtml(contract.txHash)}</a><br>block ${formatNumber(contract.blockNumber)} · ` +
        `${time} UTC · ${formatAge(contract.blockTime, context.now)}`,
    ]);
  }
  return facts;
};

/**
 * @param {ContractView} view
 * @param {PageContext} context
 */
const renderSummary = ({ contract, selectors, match }, context) => {
  const codeParts = [
    `${formatNumber(contract.codeSize)} bytes`,
    contract.codeKind === 'init' ? 'init code only, no runtime code' : 'runtime code',
    KIND_TEXT[contract.kind],
  ];
  if (selectors.length > 0) codeParts.push(pluralize(selectors.length, 'selector'));

  /** @type {[string, string][]} */
  const facts = [
    [
      'Address',
      `<code>${escapeHtml(contract.address)}</code> ${linkToExplorer(contract.address, context, 'explorer ↗')}`,
    ],
    ['Code', escapeHtml(codeParts.join(' · '))],
    ['Kept because', contract.reason ? REASON_TEXT[contract.reason] : 'not kept'],
  ];
  if (contract.label) facts.push(['Label', escapeHtml(contract.label)]);
  if (contract.proxyImpl) {
    facts.push([
      'Minimal proxy of',
      linkToExplorer(contract.proxyImpl, context, contract.proxyImpl),
    ]);
  }
  facts.push(...listCreationFacts(contract, context));
  if (match) {
    const score =
      contract.matchScore === null ? '' : ` · ${formatScore(contract.matchScore)} match`;
    facts.push([
      'Best match at creation',
      `${linkToContract(match.address, match.address)}${score} · ` +
        `<a href="/diff/${contract.address}/${match.address}">Diff</a>`,
    ]);
  }
  return `<section>
<dl class="facts">
${facts.map(([name, html]) => `<dt>${name}</dt><dd>${html}</dd>`).join('\n')}
</dl>
</section>`;
};

/** @param {ContractView} view */
const renderDecompiledSection = ({ decompilation }) => {
  let body = '<p class="note">The code of this contract is not stored.</p>';
  if (decompilation && decompilation.source !== null) {
    const lines = decompilation.source.trimEnd().split('\n');
    body =
      '<p class="note">Made by a decompiler from the bytecode. It is not the original source: ' +
      'the names of variables are made up.</p>\n' +
      `<pre class="numbered">${lines.map((line) => `<span class="l">${escapeHtml(line)}</span>`).join('\n')}</pre>`;
  } else if (decompilation) {
    body =
      `<p class="error">The decompiler could not read this code: ${escapeHtml(decompilation.error)}</p>\n` +
      '<p class="note">The opcodes of the code are in the section below.</p>';
  }
  return `<section id="decompiled">
<h2>Decompiled code</h2>
${body}
</section>`;
};

/** @param {ContractView} view */
const renderBytecodeSection = ({ contract, code, disassembly, selectors, decompilation }) => {
  if (!code || !disassembly) {
    return `<section id="bytecode">
<h2>Bytecode</h2>
<p class="note">The code of this contract is not stored: the tracker stores the code of the kept contracts only.</p>
</section>`;
  }
  const listing = disassembly.instructions
    .map(
      ({ pc, name, data }) => `${pc.toString(16).padStart(4, '0')}  ${name}${data && ` ${data}`}`,
    )
    .join('\n');
  const parts = [
    `<p class="note">Code hash <code>${escapeHtml(contract.codeHash)}</code></p>`,
    renderFold(`Raw bytecode (${pluralize(countBytes(code), 'byte')})`, code, { wraps: true }),
    renderFold(`Opcodes (${formatNumber(disassembly.instructions.length)})`, listing, {
      isOpen: decompilation?.source === null,
    }),
  ];
  if (selectors.length > 0) {
    parts.push(
      renderFold(
        `Function selectors (${selectors.length})`,
        selectors.map((it) => `0x${it}`).join('\n'),
      ),
    );
  }
  if (disassembly.metadata) {
    parts.push(renderFold('Compiler metadata', disassembly.metadata, { wraps: true }));
  }
  return `<section id="bytecode">
<h2>Bytecode</h2>
${parts.join('\n')}
</section>`;
};

/** @param {Hex} slot */
const shortenSlot = (slot) => `0x${slot.slice(2).replace(/^0+(?=.)/, '')}`;

/**
 * @param {string} hex hash of 32 bytes
 * @returns {string} `code` element with the short hash and the full one in its title
 */
const renderHash = (hex) =>
  `<code title="${escapeHtml(hex)}">${escapeHtml(`${hex.slice(0, 10)}…${hex.slice(-8)}`)}</code>`;

/**
 * @param {Hex} value 32-byte word
 * @param {PageContext} context
 * @returns {string} the word with its reading
 */
const renderWord = (value, context) =>
  `<code>${escapeHtml(value)}</code>${renderReading(value, context)}`;

/**
 * @param {StorageSlot} slot
 * @param {PageContext} context
 */
const renderCreationSlotRow = ({ slot, value }, context) => `<tr>
<td>${isVariableSlot(slot) ? `<code>${escapeHtml(shortenSlot(slot))}</code>` : renderHash(slot)}</td>
<td>${renderWord(value, context)}</td>
</tr>`;

/**
 * @param {ContractView} view
 * @param {PageContext} context
 */
const renderStorageSection = ({ contract, creation, storage }, context) => {
  /** @type {string[]} */
  const parts = [
    `<p><a class="button" href="/contract/${contract.address}/storage">Load current storage</a></p>`,
    '<p class="note">The button reads each slot of the contract from the node. Below are the ' +
      'slots that the creation transaction wrote, as the tracker recorded them at the alert.</p>',
  ];
  if (!creation) {
    parts.push(
      '<p class="note">The creation of this contract was not recorded. The tracker records a ' +
        'creation when the contract gives an alert, so a contract added by hand has no record.</p>',
    );
  } else if (!storage) {
    parts.push(
      '<p class="note">The node did not trace the creation transaction, so the storage that the ' +
        'constructor wrote is not known.</p>',
    );
  } else if (storage.total === 0) {
    parts.push('<p class="note">The creation transaction wrote no storage slot.</p>');
  } else {
    if (storage.total > storage.slots.length) {
      parts.push(
        `<p class="note">The first ${formatNumber(storage.slots.length)} of ` +
          `${formatNumber(storage.total)} slots.</p>`,
      );
    }
    parts.push(`<div class="scroll"><table>
<thead><tr><th>Slot</th><th>Value at creation</th></tr></thead>
<tbody>
${storage.slots.map((it) => renderCreationSlotRow(it, context)).join('\n')}
</tbody>
</table></div>`);
  }
  return `<section id="storage">
<h2>Storage</h2>
${parts.join('\n')}
</section>`;
};

/**
 * @param {Hex | null} constructorArgs
 * @param {PageContext} context
 */
const renderConstructorArgs = (constructorArgs, context) => {
  if (constructorArgs === null) {
    return '<p class="note">Not found: the init code does not end with the runtime code and its arguments.</p>';
  }
  if (constructorArgs === '0x') return '<p class="note">None.</p>';
  const rows = splitWords(constructorArgs).map(
    (word, index) =>
      `<tr><td>${index}</td><td><code>${escapeHtml(word)}</code>${renderReading(word, context)}</td></tr>`,
  );
  return `<div class="scroll"><table>
<thead><tr><th>#</th><th>Word</th></tr></thead>
<tbody>
${rows.join('\n')}
</tbody>
</table></div>`;
};

/**
 * @param {ContractView} view
 * @param {PageContext} context
 */
const renderDataSection = ({ contract, creation, constructorArgs }, context) => {
  if (!creation) {
    return `<section id="data">
<h2>Creation data</h2>
<p class="note">The creation of this contract was not recorded.</p>
</section>`;
  }
  const { initCode, txInput } = creation;
  let input = '<p class="note">The node did not give the creation transaction.</p>';
  if (txInput !== null && txInput === initCode) {
    input = '<p class="note">The input of the transaction is the init code.</p>';
  } else if (txInput !== null) {
    input =
      `<p class="note">A call with the selector <code>${escapeHtml(txInput.slice(0, 10))}</code>: ` +
      `a contract made the creation.</p>\n${renderFold(
        `Input (${pluralize(countBytes(txInput), 'byte')})`,
        txInput,
        {
          isOpen: txInput.length <= 1000,
          wraps: true,
        },
      )}`;
  }
  const hasRuntimeCode = contract.codeKind === 'runtime';
  return `<section id="data">
<h2>Creation data</h2>
<h3>Transaction input</h3>
${input}
<h3>Init code</h3>
${renderFold(`Init code (${pluralize(countBytes(initCode), 'byte')})`, initCode, { wraps: true })}
<h3>Constructor arguments</h3>
${hasRuntimeCode ? renderConstructorArgs(constructorArgs, context) : '<p class="note">Not known: the contract has no runtime code.</p>'}
</section>`;
};

/**
 * Renders the page of one contract: its decompiled code, bytecode, storage and creation data.
 * @param {ContractView} view
 * @param {PageContext} context
 * @returns {string} HTML document
 */
export const renderContractPage = (view, context) =>
  renderLayout({
    title: `${shortenAddress(view.contract.address)} · CA tracker`,
    body: `<h1>Contract ${escapeHtml(view.contract.address)}</h1>
<nav class="nav">
<a href="#decompiled">Decompiled code</a>
<a href="#bytecode">Bytecode</a>
<a href="#storage">Storage</a>
<a href="#data">Creation data</a>
</nav>
${renderSummary(view, context)}
${renderDecompiledSection(view)}
${renderBytecodeSection(view)}
${renderStorageSection(view, context)}
${renderDataSection(view, context)}`,
  });

/**
 * @param {SlotLabel} label
 * @param {PageContext} context
 * @returns {string} what the slot is, as the content of a table cell
 */
const renderSlotLabel = (label, context) => {
  const toBase = (/** @type {number} */ base) => `<code>0x${base.toString(16)}</code>`;
  if (label.kind === 'mapping') {
    const keys = label.keys.map((key) => `[${linkToExplorer(key, context)}]`).join('');
    return `${toBase(label.base)}${keys}<span class="reading">mapping entry</span>`;
  }
  if (label.kind === 'array') {
    return (
      `${toBase(label.base)}[${label.index}]` +
      '<span class="reading">data of an array or of a long string</span>'
    );
  }
  if (label.kind === 'named') return escapeHtml(label.name);
  if (label.kind === 'unknown') {
    return (
      `<span class="muted">slot not known</span>` +
      `<span class="reading">hashed key ${renderHash(label.hashedKey)}</span>`
    );
  }
  if (isVariableSlot(label.slot)) return `<code>${escapeHtml(shortenSlot(label.slot))}</code>`;
  return (
    `${renderHash(label.slot)}` +
    '<span class="reading">entry of a mapping or of an array, key not known</span>'
  );
};

/**
 * @param {StorageRow} row
 * @param {boolean} hasCreationColumn
 * @param {PageContext} context
 */
const renderStorageRow = ({ label, value, atCreation }, hasCreationColumn, context) => {
  const isChanged = atCreation !== null && atCreation !== value;
  const before =
    atCreation === null
      ? '<span class="muted">not written</span>'
      : renderWord(atCreation, context);
  return `<tr${isChanged ? ' class="changed"' : ''}>
<td>${renderSlotLabel(label, context)}</td>${hasCreationColumn ? `\n<td>${before}</td>` : ''}
<td>${renderWord(value, context)}</td>
</tr>`;
};

/**
 * @param {StorageView} view
 * @returns {string} what the reader must know about the source of the rows
 */
const renderStorageNote = ({ source, blockNumber, rows }) => {
  if (source === 'none') {
    return (
      '<p class="error">The node did not give the storage. It needs the method ' +
      '<code>debug_storageRangeAt</code> for the full storage; without it the page can show only ' +
      'the slots that were recorded at the creation of the contract.</p>'
    );
  }
  if (source === 'slots') {
    return (
      '<p class="note">The node has no storage dump (<code>debug_storageRangeAt</code>), so the ' +
      'page shows only the slots that the creation transaction wrote, with their values now.</p>'
    );
  }
  if (rows.length === 0) {
    return `<p class="note">The contract has no storage at block ${formatNumber(blockNumber ?? 0)}.</p>`;
  }
  return (
    `<p class="note">${pluralize(rows.length, 'slot')} at the start of block ` +
    `${formatNumber(blockNumber ?? 0)}. The node gives a slot by the hash of its number: the key ` +
    'of a mapping entry is found only if it is an address that the tracker knows for this ' +
    'contract.</p>'
  );
};

/**
 * Renders the storage of a contract as the node has it now.
 * @param {StorageView} view
 * @param {PageContext} context
 * @returns {string} HTML document
 */
export const renderStoragePage = (view, context) => {
  const { contract, rows, nextKey, hasCreationStorage } = view;
  const page = `/contract/${contract.address}`;
  const table =
    rows.length === 0
      ? ''
      : `<div class="scroll"><table>
<thead><tr><th>Slot</th>${hasCreationStorage ? '<th>Value at creation</th>' : ''}<th>Value now</th></tr></thead>
<tbody>
${rows.map((row) => renderStorageRow(row, hasCreationStorage, context)).join('\n')}
</tbody>
</table></div>`;
  const pager = nextKey
    ? `<div class="pager"><a href="${page}/storage?start=${escapeHtml(nextKey)}">Next slots →</a></div>`
    : '';
  return renderLayout({
    title: `Storage ${shortenAddress(contract.address)} · CA tracker`,
    body: `<h1>Storage of ${escapeHtml(contract.address)}</h1>
<nav class="nav">
<a href="${page}">← Contract</a>
<a href="${page}/storage">Read again</a>
</nav>
<section>
${renderStorageNote(view)}
${table}
${pager}
</section>`,
  });
};

/**
 * @param {string} kind class of the row
 * @param {string} sign
 * @param {DiffLine | undefined} a line of the base side
 * @param {DiffLine | undefined} b line of the contract side
 */
const renderDiffRow = (kind, sign, a, b) =>
  `<div class="r${kind && ` ${kind}`}"><span class="g">${a?.label ?? ''}</span>` +
  `<span class="g">${b?.label ?? ''}</span><span class="s">${sign}</span>` +
  `<span class="t">${escapeHtml((sign === '+' ? b : a)?.text ?? '')}</span></div>`;

/**
 * @param {DiffItem} item
 * @param {DiffLine[]} a
 * @param {DiffLine[]} b
 * @returns {string} one row, or two rows for a changed line
 */
const renderDiffItem = (item, a, b) => {
  if (item.kind === 'skip') {
    return `<div class="r skip">⋯ ${pluralize(item.count, 'equal line')}</div>`;
  }
  const lineA = item.a === null ? undefined : a[item.a];
  const lineB = item.b === null ? undefined : b[item.b];
  if (item.kind === 'removed') return renderDiffRow('del', '−', lineA, undefined);
  if (item.kind === 'added') return renderDiffRow('add', '+', undefined, lineB);
  if (item.kind === 'changed') {
    return `${renderDiffRow('chg', '−', lineA, undefined)}\n${renderDiffRow('chg', '+', undefined, lineB)}`;
  }
  return renderDiffRow('', ' ', lineA, lineB);
};

/**
 * @param {DiffSection} section
 * @param {string} note what the reader must know about the comparison
 */
const renderDiffBody = (section, note) => {
  if (!section.ok) return `<p class="error">No diff: ${escapeHtml(section.reason)}.</p>`;
  const { stats, items, a, b } = section;
  if (stats.added + stats.removed + stats.changed === 0) {
    return `<p class="note">No difference: ${pluralize(stats.same, 'equal line')}.</p>`;
  }
  return `<p class="note stats"><span class="add">+${formatNumber(stats.added)}</span>
<span class="del">−${formatNumber(stats.removed)}</span>
<span class="chg">~${formatNumber(stats.changed)}</span>
· ${pluralize(stats.same, 'equal line')}. ${note}</p>
<div class="diff"><div class="rows">
${items.map((item) => renderDiffItem(item, a, b)).join('\n')}
</div></div>`;
};

/**
 * @param {Object} param
 * @param {string} param.id
 * @param {string} param.title
 * @param {string} param.note
 * @param {DiffSection} param.section
 */
const renderDiffSection = ({ id, title, note, section }) => `<section id="${id}">
<h2>${title}</h2>
${renderDiffBody(section, note)}
</section>`;

/**
 * @param {string} role
 * @param {Contract} contract
 * @param {PageContext} context
 */
const renderDiffSide = (role, contract, context) => `<div class="panel">
<h2>${role}</h2>
<dl class="facts">
<dt>Address</dt><dd>${linkToContract(contract.address, contract.address)}</dd>
<dt>Code</dt><dd>${formatNumber(contract.codeSize)} bytes</dd>
<dt>Created</dt><dd>${formatAge(contract.blockTime, context.now)}</dd>
${contract.txFrom ? `<dt>Sender</dt><dd>${linkToExplorer(contract.txFrom, context, contract.txFrom)}</dd>` : ''}
${contract.label ? `<dt>Label</dt><dd>${escapeHtml(contract.label)}</dd>` : ''}
</dl>
</div>`;

/**
 * @param {DiffView} view
 * @returns {string} what the fingerprints of the two codes say
 */
const describeSimilarity = ({ similarity, contract, base }) => {
  const parts = [`${formatScore(similarity.score)} match`];
  if (similarity.identical) parts.push('identical code');
  else if (similarity.sameSkeleton) parts.push('the same opcodes, other constants');
  if (similarity.totalSelectors > 0) {
    parts.push(`${similarity.sharedSelectors} of ${similarity.totalSelectors} selectors in common`);
  }
  const sizeDelta = contract.codeSize - base.codeSize;
  if (sizeDelta !== 0) {
    parts.push(`${sizeDelta > 0 ? '+' : '−'}${formatNumber(Math.abs(sizeDelta))} bytes`);
  }
  return parts.join(' · ');
};

/**
 * Renders the diff of a contract with a base contract: the decompiled code and the opcodes.
 * @param {DiffView} view
 * @param {PageContext} context
 * @returns {string} HTML document
 */
export const renderDiffPage = (view, context) => {
  const { contract, base } = view;
  return renderLayout({
    title: `Diff ${shortenAddress(contract.address)} · CA tracker`,
    body: `<h1>Diff of ${escapeHtml(shortenAddress(contract.address))} with ${escapeHtml(shortenAddress(base.address))}</h1>
<nav class="nav">
<a href="#source">Decompiled code</a>
<a href="#opcodes">Opcodes</a>
</nav>
<div class="pair">
${renderDiffSide('Base, the − lines', base, context)}
${renderDiffSide('Contract, the + lines', contract, context)}
</div>
<p class="note">${escapeHtml(describeSimilarity(view))}</p>
${renderDiffSection({
  id: 'source',
  title: 'Decompiled code',
  note: 'The indent of a line is not compared.',
  section: view.source,
})}
${renderDiffSection({
  id: 'opcodes',
  title: 'Opcodes',
  note: 'A ~ line is the same opcode with other PUSH data: a constant, an address or a jump target.',
  section: view.opcodes,
})}`,
  });
};

/**
 * @param {Contract} contract
 * @param {PageContext} context
 */
const renderIndexRow = (contract, context) => {
  const match =
    contract.matchAddress && contract.matchScore !== null
      ? `${formatScore(contract.matchScore)} · ` +
        `<a href="/diff/${contract.address}/${contract.matchAddress}">diff with ` +
        `${escapeHtml(shortenAddress(contract.matchAddress))}</a>`
      : '<span class="muted">none</span>';
  return `<tr>
<td>${linkToContract(contract.address, contract.address)}${contract.label ? `<span class="reading">${escapeHtml(contract.label)}</span>` : ''}</td>
<td>${contract.blockTime > 0 ? formatAge(contract.blockTime, context.now) : '<span class="muted">added by hand</span>'}</td>
<td>${formatNumber(contract.codeSize)} B</td>
<td>${contract.reason ?? ''}</td>
<td>${contract.txFrom ? linkToExplorer(contract.txFrom, context) : ''}</td>
<td>${match}</td>
</tr>`;
};

/**
 * Renders the list of the kept contracts.
 * @param {Object} list
 * @param {Contract[]} list.contracts contracts of the page
 * @param {number} list.total         number of all the kept contracts
 * @param {number} list.page          number of the page from 1
 * @param {number} list.pageSize
 * @param {PageContext} context
 * @returns {string} HTML document
 */
export const renderIndexPage = ({ contracts, total, page, pageSize }, context) => {
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const links = [];
  if (page > 1) links.push(`<a href="/?page=${page - 1}">← Newer</a>`);
  if (page < pageCount) links.push(`<a href="/?page=${page + 1}">Older →</a>`);
  const pager =
    links.length > 0
      ? `<div class="pager"><span class="muted">Page ${page} of ${pageCount}</span>${links.join('')}</div>`
      : '';
  const body =
    contracts.length === 0
      ? '<p class="note">No contracts yet. A contract comes here when it gives an alert or when it is added by hand.</p>'
      : `<div class="scroll"><table>
<thead><tr><th>Contract</th><th>Created</th><th>Code</th><th>Kept as</th><th>Sender</th><th>Match at creation</th></tr></thead>
<tbody>
${contracts.map((it) => renderIndexRow(it, context)).join('\n')}
</tbody>
</table></div>
${pager}`;
  return renderLayout({
    title: 'Contracts · CA tracker',
    body: `<h1>Contracts <span class="muted">${formatNumber(total)}</span></h1>
<section>
${body}
</section>`,
  });
};

/**
 * Renders a page with one message: an address that is not recorded, an unknown path.
 * @param {Object} param
 * @param {string} param.title
 * @param {string} param.message
 * @returns {string} HTML document
 */
export const renderMessagePage = ({ title, message }) =>
  renderLayout({
    title: `${title} · CA tracker`,
    body: `<h1>${escapeHtml(title)}</h1>
<p class="note">${escapeHtml(message)}</p>
<p><a href="/">All contracts</a></p>`,
  });
