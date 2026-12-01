/* eslint-disable camelcase */
import { escapeHtml, formatAge, formatNumber, shortenAddress } from '#src/utils/format.js';
import { renderContractLine, renderContractReport, renderStatus } from './messages.js';

/**
 * @import { InlineKeyboardButton, InlineKeyboardMarkup } from 'node-telegram-bot-api'
 * @import { ContractReport } from '#src/app/creation-tracker.js'
 * @import { Contract, WatchEntry } from '#src/app/domain/types.ts'
 * @import { TrackerSettingsValues } from '#src/app/tracker-settings.js'
 * @import { RenderContext, StatusView } from './messages.js'
 */

/**
 * One view of the bot: a text with its inline buttons.
 * @typedef {Object} Screen
 * @property {string} text
 * @property {InlineKeyboardMarkup} [keyboard]
 */

/**
 * A watched address with the statistics of its contracts.
 * @typedef {Object} WatchItem
 * @property {WatchEntry} entry
 * @property {number} contractCount
 * @property {number} lastBlockTime unix time of the latest contract, seconds; 0 if none
 */

/** Items on one page of a list. A caller reads one item more to know if a next page exists. */
export const PAGE_SIZE = 8;

/** Similarity levels that the settings screen offers. */
const THRESHOLD_CHOICES = [70, 80, 90, 95];
/** Block counts that the rescan screen offers. */
const RESCAN_CHOICES = [1000, 5000, 20_000];

/**
 * Callback data of the buttons: `action[:argument[:flag]]`. An address takes 42 bytes, so
 * each value fits the Telegram limit of 64 bytes.
 */
export const Action = {
  menu: 'm',
  finish: 'fin',
  watchlist: 'wl',
  watchEntry: 'w',
  watchPrompt: 'wa',
  watchConfirmRemove: 'wq',
  watchRemove: 'wr',
  watchRemoveAll: 'wx',
  watchLabelPrompt: 'wn',
  watchContracts: 'wc',
  contracts: 'cl',
  contract: 'c',
  inspectPrompt: 'ci',
  contractPrompt: 'rp',
  contractAdd: 'ra',
  contractRemove: 'rr',
  watchDeployer: 'cw',
  settings: 'st',
  setMode: 'sm',
  setThreshold: 'sh',
  thresholdPrompt: 'shp',
  status: 'ss',
  rescan: 'rs',
  rescanRun: 'rn',
  rescanPrompt: 'rnp',
};

/**
 * Flag of a contract card: `n` — a card of the menu with the navigation row; `a` — an alert,
 * which stays an alert after a press of its buttons.
 * @typedef {'n' | 'a'} CardFlag
 */

/**
 * @param {string} text
 * @param {string} action
 * @param {...(string | number)} parts argument and flag of the action
 * @returns {InlineKeyboardButton}
 */
const button = (text, action, ...parts) => ({
  text,
  callback_data: [action, ...parts].join(':'),
});

const MENU_BUTTON = button('🏠 Menu', Action.menu);

/**
 * @param {boolean} isOn
 * @param {string} text
 */
const mark = (isOn, text) => (isOn ? `✅ ${text}` : text);

/**
 * Builds the row with the buttons of the previous and of the next page.
 * @param {number} page from 0
 * @param {boolean} hasNext
 * @param {string} action
 * @param {string} [argument] goes before the page number
 * @returns {InlineKeyboardButton[][]} no row if there is one page only
 */
const buildPager = (page, hasNext, action, argument) => {
  const parts = argument === undefined ? [] : [argument];
  /** @type {InlineKeyboardButton[]} */
  const row = [];
  if (page > 0) row.push(button('◀️ Newer', action, ...parts, page - 1));
  if (hasNext) row.push(button('Older ▶️', action, ...parts, page + 1));
  return row.length > 0 ? [row] : [];
};

/**
 * Splits buttons into rows.
 * @param {InlineKeyboardButton[]} buttons
 * @param {number} perRow
 * @returns {InlineKeyboardButton[][]}
 */
const toRows = (buttons, perRow) => {
  /** @type {InlineKeyboardButton[][]} */
  const rows = [];
  for (let i = 0; i < buttons.length; i += perRow) rows.push(buttons.slice(i, i + perRow));
  return rows;
};

/** @param {WatchEntry} entry */
const nameOf = (entry) => entry.label || shortenAddress(entry.address);

/**
 * @param {Object} param
 * @param {TrackerSettingsValues} param.settings
 * @param {number} param.watchCount
 * @param {number} param.contractCount kept contracts
 * @param {{enabled: boolean, reason: string}} param.trace
 * @returns {Screen}
 */
export const buildMainScreen = ({ settings, watchCount, contractCount, trace }) => ({
  text: [
    '🤖 <b>Contract creation tracker</b>',
    '',
    `Mode: <b>${settings.mode}</b> · alert from ${settings.threshold}% match`,
    `Creations by contracts (CREATE/CREATE2): ${trace.enabled ? 'on' : `off — ${escapeHtml(trace.reason)}`}`,
    '',
    '👁 <b>Watchlist</b> — the addresses whose new contracts are reported',
    '🗂 <b>Contracts</b> — the caught contracts. The bytecode of each new contract is compared with them, and a similar one joins them.',
    '',
    '✅ Finish removes this menu and your answers from the chat.',
  ].join('\n'),
  keyboard: {
    inline_keyboard: [
      [
        button(`👁 Watchlist (${watchCount})`, Action.watchlist, 0),
        button(`🗂 Contracts (${contractCount})`, Action.contracts, 0),
      ],
      [button('🔍 Check contract', Action.inspectPrompt), button('⚙️ Settings', Action.settings)],
      [button('📊 Status', Action.status), button('✅ Finish', Action.finish)],
    ],
  },
});

/**
 * Builds the screen of a question. The next text of the user is the answer.
 * @param {string} text the question
 * @param {string} backData callback data of the screen that the cancel button opens
 * @returns {Screen}
 */
export const buildPromptScreen = (text, backData) => ({
  text,
  keyboard: { inline_keyboard: [[{ text: '✖️ Cancel', callback_data: backData }]] },
});

/**
 * @param {WatchItem[]} items all the watched addresses
 * @param {number} page from 0
 * @param {RenderContext} context
 * @returns {Screen}
 */
export const buildWatchlistScreen = (items, page, context) => {
  const start = page * PAGE_SIZE;
  const pageItems = items.slice(start, start + PAGE_SIZE);
  const lines = pageItems.map(({ entry, contractCount, lastBlockTime }, i) => {
    const label = entry.label ? `<b>${escapeHtml(entry.label)}</b> ` : '';
    const stats =
      contractCount > 0
        ? `${contractCount} contracts, last ${formatAge(lastBlockTime, context.now)}`
        : 'no contracts yet';
    return `${start + i + 1}. ${label}<code>${entry.address}</code>\n     ${stats}`;
  });
  const text =
    items.length === 0
      ? '👁 <b>Watchlist</b>\n\nThe watchlist is empty. Add a deployer wallet, a factory or a contract.'
      : [`👁 <b>Watchlist (${items.length})</b>`, '', ...lines].join('\n');
  return {
    text,
    keyboard: {
      inline_keyboard: [
        ...toRows(
          pageItems.map(({ entry }) => button(nameOf(entry), Action.watchEntry, entry.address)),
          2,
        ),
        ...buildPager(page, start + PAGE_SIZE < items.length, Action.watchlist),
        [button('➕ Add to watchlist', Action.watchPrompt), MENU_BUTTON],
      ],
    },
  };
};

/**
 * @param {WatchItem} item
 * @param {RenderContext} context
 * @returns {Screen}
 */
export const buildWatchEntryScreen = ({ entry, contractCount, lastBlockTime }, context) => ({
  text: [
    `👁 <b>${escapeHtml(nameOf(entry))}</b>`,
    '',
    `<code>${entry.address}</code>`,
    `<a href="${context.explorerUrl}/address/${entry.address}">Open in the explorer</a>`,
    `On the watchlist for ${formatAge(entry.addedAt, context.now).replace(' ago', '')}`,
    contractCount > 0
      ? `Contracts: ${contractCount}, last ${formatAge(lastBlockTime, context.now)}`
      : 'Contracts: none yet. A rescan finds the recent ones.',
  ].join('\n'),
  keyboard: {
    inline_keyboard: [
      [
        button(`🗂 Contracts (${contractCount})`, Action.watchContracts, entry.address, 0),
        button('✏️ Label', Action.watchLabelPrompt, entry.address),
      ],
      [
        button('🔄 Rescan', Action.rescan),
        button('🗑 Remove', Action.watchConfirmRemove, entry.address),
      ],
      [button('⬅️ Watchlist', Action.watchlist, 0), MENU_BUTTON],
    ],
  },
});

/**
 * @param {WatchItem} item
 * @returns {Screen}
 */
export const buildRemoveConfirmScreen = ({ entry, contractCount }) => ({
  text:
    `🗑 Remove <b>${escapeHtml(nameOf(entry))}</b> from the watchlist?\n\n` +
    `<code>${entry.address}</code>\n\n${
      contractCount > 0
        ? `Its ${contractCount} contracts can stay: then new bytecode is still compared with them.`
        : 'It has no recorded contracts.'
    }`,
  keyboard: {
    inline_keyboard: [
      contractCount > 0
        ? [
            button('🗑 Remove, keep contracts', Action.watchRemove, entry.address),
            button('🗑 Remove with contracts', Action.watchRemoveAll, entry.address),
          ]
        : [button('🗑 Yes, remove', Action.watchRemove, entry.address)],
      [button('Cancel', Action.watchEntry, entry.address)],
    ],
  },
});

/**
 * Builds a list of contracts with one button for each contract.
 * @param {Object} param
 * @param {string} param.title
 * @param {string} param.emptyText
 * @param {Contract[]} param.contracts one page plus one contract, if a next page exists
 * @param {number} param.page from 0
 * @param {string} param.action action of the page buttons
 * @param {string} [param.argument] argument of the page buttons
 * @param {InlineKeyboardButton[]} param.footer last row of buttons
 * @param {RenderContext} context
 * @returns {Screen}
 */
export const buildContractListScreen = (
  { title, emptyText, contracts, page, action, argument, footer },
  context,
) => {
  const pageContracts = contracts.slice(0, PAGE_SIZE);
  const text =
    pageContracts.length === 0
      ? `${title}\n\n${emptyText}`
      : [title, '', ...pageContracts.map((it) => renderContractLine(it, context))].join('\n');
  return {
    text,
    keyboard: {
      inline_keyboard: [
        ...toRows(
          pageContracts.map((it) =>
            button(it.label || shortenAddress(it.address), Action.contract, it.address),
          ),
          2,
        ),
        ...buildPager(page, contracts.length > PAGE_SIZE, action, argument),
        footer,
      ],
    },
  };
};

/**
 * Builds the buttons of a contract card.
 *
 * A kept contract has the button to remove it, a contract that is not kept has the button to
 * add it. An alert of a watched address has no remove button: its contract is kept on purpose.
 * @param {ContractReport} report
 * @param {Object} options
 * @param {CardFlag} options.flag
 * @param {boolean} options.isSenderWatched the transaction sender is on the watchlist
 * @returns {InlineKeyboardMarkup | undefined} undefined if the card has no buttons
 */
export const buildContractKeyboard = ({ contract, watch }, { flag, isSenderWatched }) => {
  const { address, txFrom, reason } = contract;
  /** @type {InlineKeyboardButton[]} */
  const actions = [];
  if (!reason) {
    actions.push(button('➕ Add to contracts', Action.contractAdd, address, flag));
  } else if (flag === 'n' || !watch) {
    actions.push(button('🗑 Remove contract', Action.contractRemove, address, flag));
  }
  if (txFrom && !isSenderWatched) {
    actions.push(button('👁 Watch deployer', Action.watchDeployer, address, flag));
  } else if (txFrom && flag === 'n') {
    actions.push(button('👁 Deployer', Action.watchEntry, txFrom));
  }

  /** @type {InlineKeyboardButton[][]} */
  const rows = actions.length > 0 ? [actions] : [];
  if (flag === 'n') rows.push([button('⬅️ Contracts', Action.contracts, 0), MENU_BUTTON]);
  return rows.length > 0 ? { inline_keyboard: rows } : undefined;
};

/**
 * Builds the card of a contract: an alert or a view of the menu.
 * @param {ContractReport} report
 * @param {{flag: CardFlag, isSenderWatched: boolean}} options
 * @param {RenderContext} context
 * @returns {Screen}
 */
export const buildContractScreen = (report, options, context) => ({
  text: renderContractReport(report, context),
  keyboard: buildContractKeyboard(report, options),
});

/**
 * @param {TrackerSettingsValues} settings
 * @param {{enabled: boolean, reason: string}} trace
 * @returns {Screen}
 */
export const buildSettingsScreen = ({ mode, threshold }, trace) => {
  const lines = [
    '⚙️ <b>Settings</b>',
    '',
    '<b>Mode</b>',
    mode === 'all'
      ? 'All: each creation on the chain is recorded. Alerts: the watched addresses and a bytecode similar to one of the contracts.'
      : 'Watchlist: only the creations of the watched addresses are recorded and reported.',
  ];
  if (mode === 'all' && !trace.enabled) {
    lines.push('⚠️ The node has no trace API: only direct deploys are seen.');
  }
  lines.push(
    '',
    `<b>Similarity alert</b>: from ${threshold}% match. A similar contract joins the contracts.`,
  );
  return {
    text: lines.join('\n'),
    keyboard: {
      inline_keyboard: [
        [
          button(mark(mode === 'watchlist', 'Watchlist only'), Action.setMode, 'watchlist'),
          button(mark(mode === 'all', 'All creations'), Action.setMode, 'all'),
        ],
        [
          ...THRESHOLD_CHOICES.map((it) =>
            button(mark(threshold === it, `${it}%`), Action.setThreshold, it),
          ),
          button(
            THRESHOLD_CHOICES.includes(threshold) ? '✏️' : `✅ ${threshold}%`,
            Action.thresholdPrompt,
          ),
        ],
        [button('🔄 Rescan blocks', Action.rescan)],
        [MENU_BUTTON],
      ],
    },
  };
};

/**
 * @param {StatusView} view
 * @param {number} now ms
 * @returns {Screen}
 */
export const buildStatusScreen = (view, now) => ({
  text: renderStatus(view, now),
  keyboard: { inline_keyboard: [[button('🔄 Refresh', Action.status), MENU_BUTTON]] },
});

/**
 * @param {number} maxBlocks largest range of one rescan
 * @returns {Screen}
 */
export const buildRescanScreen = (maxBlocks) => ({
  text:
    '🔄 <b>Rescan</b>\n\n' +
    'Scans the latest blocks again. Use it after you add an address to find the contracts ' +
    `that it created before. At most ${formatNumber(maxBlocks)} blocks.\n\n` +
    'How many blocks?',
  keyboard: {
    inline_keyboard: [
      RESCAN_CHOICES.filter((it) => it <= maxBlocks).map((it) =>
        button(formatNumber(it), Action.rescanRun, it),
      ),
      [button('✏️ Other number', Action.rescanPrompt)],
      [button('⬅️ Settings', Action.settings), MENU_BUTTON],
    ],
  },
});

/**
 * Builds a screen of one text with the menu button and optional action buttons before it.
 * @param {string} text
 * @param {...InlineKeyboardButton} buttons
 * @returns {Screen}
 */
export const buildNoteScreen = (text, ...buttons) => ({
  text,
  keyboard: { inline_keyboard: [[...buttons, MENU_BUTTON]] },
});

/** Buttons that open a prompt again after a wrong input. */
export const RetryButton = {
  watch: button('➕ Try again', Action.watchPrompt),
  inspect: button('🔍 Try again', Action.inspectPrompt),
  contract: button('➕ Try again', Action.contractPrompt),
  threshold: button('✏️ Try again', Action.thresholdPrompt),
  rescan: button('✏️ Try again', Action.rescanPrompt),
};
