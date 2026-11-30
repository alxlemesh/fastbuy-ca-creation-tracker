/**
 * @import { BlockFollowerStatus } from '#src/app/block-follower.js'
 * @import { ContractReport } from '#src/app/creation-tracker.js'
 * @import { Contract, Match, Similarity } from '#src/app/domain/types.ts'
 * @import { ContractCounts } from '#src/app/types/core.ts'
 * @import { TrackerSettingsValues } from '#src/app/tracker-settings.js'
 */

/**
 * What the renderers need to know outside of their data.
 * @typedef {Object} RenderContext
 * @property {string} explorerUrl                       block explorer base URL without the last slash
 * @property {(address: string) => string} getLabel     operator label of an address, '' if none
 * @property {number} now                               current time, ms
 */

/** Telegram accepts at most 4096 characters in one message. */
export const MAX_MESSAGE_LENGTH = 4000;

const KIND_TEXT = {
  direct: 'direct deploy',
  create: 'CREATE',
  create2: 'CREATE2',
  manual: 'added by hand',
};

/**
 * Escapes a text for a Telegram message in the HTML parse mode.
 * @param {string} text
 */
export const escapeHtml = (text) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** @param {string} address */
export const shortenAddress = (address) => `${address.slice(0, 6)}…${address.slice(-4)}`;

/** @param {number} value */
export const formatNumber = (value) => value.toLocaleString('en-US');

/**
 * @param {number} score 0..1
 * @returns {string} percent with one decimal; 100% only for the exact 1
 */
export const formatScore = (score) => {
  if (score >= 1) return '100%';
  return `${Math.min(score * 100, 99.9).toFixed(1)}%`;
};

/**
 * @param {number} seconds
 * @returns {string} the two largest units, for example `3h 12m`
 */
export const formatDuration = (seconds) => {
  const total = Math.max(0, Math.floor(seconds));
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${total % 60}s`;
  return `${total}s`;
};

/**
 * @param {number} blockTime unix time, seconds; 0 if unknown
 * @param {number} now ms
 */
export const formatAge = (blockTime, now) =>
  blockTime > 0 ? `${formatDuration(now / 1000 - blockTime)} ago` : 'age unknown';

/**
 * Renders an address as a link to the explorer with the label of the address, if it has one.
 * @param {string} address
 * @param {RenderContext} context
 */
export const renderAddress = (address, { explorerUrl, getLabel }) => {
  const link = `<a href="${explorerUrl}/address/${address}">${shortenAddress(address)}</a>`;
  const label = getLabel(address);
  return label ? `${link} (<b>${escapeHtml(label)}</b>)` : link;
};

/**
 * @param {Similarity} similarity
 * @returns {string} '' if the codes are only similar
 */
const describeSimilarity = ({ identical, sameSkeleton }) => {
  if (identical) return ' identical code';
  if (sameSkeleton) return ' same code, other constants';
  return '';
};

/**
 * @param {Match} match
 * @param {Contract} contract the examined contract
 * @param {RenderContext} context
 */
const renderMatch = (match, contract, context) => {
  const parts = [
    `▪️ <b>${formatScore(match.score)}</b>${describeSimilarity(match)} — ${renderAddress(
      match.contract.address,
      context,
    )}`,
  ];
  // a contract added by hand has no creation time
  if (match.contract.blockTime > 0) parts.push(formatAge(match.contract.blockTime, context.now));
  if (match.copies > 1) parts.push(`×${match.copies} copies`);
  if (!match.sameSkeleton) {
    if (match.totalSelectors > 0) {
      parts.push(`selectors ${match.sharedSelectors}/${match.totalSelectors}`);
    }
    const sizeDelta = contract.codeSize - match.contract.codeSize;
    if (sizeDelta !== 0) parts.push(`${sizeDelta > 0 ? '+' : '−'}${Math.abs(sizeDelta)} B`);
  }
  return parts.join(' · ');
};

/**
 * @param {ContractReport} report
 * @param {RenderContext} context
 * @returns {string[]}
 */
const renderMatches = ({ contract, matches }, context) => {
  if (matches.length === 0) return ['<b>Match to previous:</b> none, the code is new'];
  return ['<b>Match to previous</b>', ...matches.map((it) => renderMatch(it, contract, context))];
};

/**
 * @param {ContractReport} report
 * @returns {string}
 */
const renderHeadline = ({ contract, watch, matches }) => {
  if (!watch) {
    const best = matches[0] ? ` · ${formatScore(matches[0].score)} match` : '';
    return contract.reason === 'similar'
      ? `🧬 <b>Similar contract by an unknown deployer</b>${best}`
      : '📄 <b>Contract</b>';
  }
  const name = `<b>${escapeHtml(watch.entry.label || shortenAddress(watch.entry.address))}</b>`;
  if (watch.role === 'deployer') return `🚨 ${name} deployed a contract`;
  if (watch.role === 'factory') return `🚨 Factory ${name} created a contract`;
  return `🚨 Contract created in a call to ${name}`;
};

/**
 * Renders the card of a contract: the alert of a new creation and the answer to `/info`.
 * @param {ContractReport} report
 * @param {RenderContext} context
 * @returns {string}
 */
export const renderContractReport = (report, context) => {
  const { contract, cloneCount, deployer, selectorCount } = report;
  const { explorerUrl, now } = context;

  const codeParts = [`${formatNumber(contract.codeSize)} bytes`];
  if (contract.codeKind === 'init') codeParts.push('init code only, no runtime code');
  if (selectorCount > 0) codeParts.push(`${selectorCount} selectors`);
  codeParts.push(KIND_TEXT[contract.kind]);

  const lines = [
    renderHeadline(report),
    '',
    `<code>${contract.address}</code>`,
    `📦 ${codeParts.join(' · ')}`,
  ];

  if (contract.proxyImpl) {
    lines.push(`🎯 Minimal proxy of ${renderAddress(contract.proxyImpl, context)}`);
  }
  if (contract.txFrom) {
    const ordinal = `contract #${deployer.count + 1} of this sender`;
    const previous =
      deployer.count > 0 ? `, previous ${formatAge(deployer.lastBlockTime, now)}` : '';
    lines.push(`👤 ${renderAddress(contract.txFrom, context)} · ${ordinal}${previous}`);
  }
  if (contract.creator && contract.creator !== contract.txFrom) {
    lines.push(`🏭 Created by ${renderAddress(contract.creator, context)}`);
  }
  if (contract.txTo && contract.txTo !== contract.creator) {
    lines.push(`📨 Transaction to ${renderAddress(contract.txTo, context)}`);
  }
  if (contract.txHash) {
    const time = new Date(contract.blockTime * 1000).toISOString().slice(0, 19).replace('T', ' ');
    lines.push(
      `🔗 <a href="${explorerUrl}/tx/${contract.txHash}">Transaction</a>` +
        ` · block ${formatNumber(contract.blockNumber)} · ${time} UTC`,
    );
  }
  if (contract.label) lines.push(`🏷 ${escapeHtml(contract.label)}`);

  lines.push('', ...renderMatches(report, context));
  if (cloneCount > 0) {
    lines.push(`♻️ Same opcodes as ${formatNumber(cloneCount)} other recorded contracts`);
  }
  return lines.join('\n');
};

/**
 * Renders one line of a contract list.
 * @param {Contract} contract
 * @param {RenderContext} context
 */
export const renderContractLine = (contract, context) => {
  const parts = [
    `<code>${contract.address}</code>`,
    ...(contract.blockTime > 0 ? [formatAge(contract.blockTime, context.now)] : []),
    `${formatNumber(contract.codeSize)} B`,
  ];
  if (contract.txFrom) parts.push(`by ${renderAddress(contract.txFrom, context)}`);
  if (contract.matchScore !== null) parts.push(`match ${formatScore(contract.matchScore)}`);
  return `• ${parts.join(' · ')}`;
};

/**
 * @typedef {Object} StatusView
 * @property {TrackerSettingsValues} settings
 * @property {BlockFollowerStatus} follower
 * @property {{enabled: boolean, reason: string}} trace
 * @property {number} watchCount
 * @property {number} referenceCodeCount
 * @property {ContractCounts} counts
 * @property {number} startedAt ms
 */

/**
 * @param {StatusView} view
 * @param {number} now ms
 */
export const renderStatus = (view, now) => {
  const { settings, follower, trace, counts } = view;
  const lag =
    follower.head !== undefined && follower.cursor !== undefined
      ? follower.head - follower.cursor
      : undefined;
  const lines = [
    '📊 <b>Status</b>',
    `Mode: <b>${settings.mode}</b> · alert from ${settings.threshold}% match`,
    follower.cursor === undefined
      ? 'Blocks: no block is scanned yet'
      : `Blocks: scanned ${formatNumber(follower.cursor)} · lag ${lag ?? '?'}`,
    `Inner creations (CREATE/CREATE2): ${trace.enabled ? 'on' : `off — ${escapeHtml(trace.reason)}`}`,
    `Watchlist: ${view.watchCount} addresses`,
    `Contracts: ${formatNumber(counts.kept)} with ${view.referenceCodeCount} different codes — new code is compared with them`,
    `All recorded creations: ${formatNumber(counts.total)}`,
    `Uptime: ${formatDuration((now - view.startedAt) / 1000)}`,
  ];
  if (follower.failures > 0) {
    lines.push(
      `⚠️ Node: ${follower.failures} failures in a row — ${escapeHtml(follower.lastError ?? '')}`,
    );
  } else {
    lines.push('Node: OK');
  }
  if (follower.partialBlocks > 0) {
    lines.push(
      `⚠️ The node could not trace ${formatNumber(follower.partialBlocks)} blocks: ` +
        'only direct deploys were read there',
    );
  }
  if (follower.rescanning) lines.push('🔄 A rescan is in progress');
  return lines.join('\n');
};

/**
 * Splits a text into messages of at most `maxLength` characters at line ends.
 * @param {string} text
 * @param {number} [maxLength]
 * @returns {string[]}
 */
export const splitMessage = (text, maxLength = MAX_MESSAGE_LENGTH) => {
  /** @type {string[]} */
  const messages = [];
  let current = '';
  for (const line of text.split('\n')) {
    const next = current ? `${current}\n${line}` : line;
    if (next.length > maxLength && current) {
      messages.push(current);
      current = line;
    } else {
      current = next;
    }
  }
  if (current) messages.push(current);
  return messages;
};
