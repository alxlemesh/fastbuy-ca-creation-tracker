/* eslint-disable camelcase */
import { setImmediate } from 'node:timers/promises';
import TelegramBot from 'node-telegram-bot-api';
import { escapeHtml, formatNumber } from '#src/utils/format.js';
import { ADDRESS_RE, toAddress } from '#src/utils/to-address.js';
import { splitMessage } from './messages.js';
import {
  Action,
  buildContractListScreen,
  buildContractScreen,
  buildMainScreen,
  buildNoteScreen,
  buildPromptScreen,
  buildRemoveConfirmScreen,
  buildRescanScreen,
  buildSettingsScreen,
  buildStatusScreen,
  buildWatchEntryScreen,
  buildWatchlistScreen,
  PAGE_SIZE,
  RetryButton,
} from './screens.js';
import { SendQueue } from './send-queue.js';

/**
 * @import { CallbackQuery, InlineKeyboardButton, InlineKeyboardMarkup, Message } from 'node-telegram-bot-api'
 * @import { BlockFollower } from '#src/app/block-follower.js'
 * @import { ContractReport, CreationTracker } from '#src/app/creation-tracker.js'
 * @import { Address, WatchEntry } from '#src/app/domain/types.ts'
 * @import { TrackerSettings } from '#src/app/tracker-settings.js'
 * @import { ContractStore } from '#src/app/types/core.ts'
 * @import { WatchlistStore } from '#src/infra/db/watchlist-store.js'
 * @import { Logger } from '#src/utils/logger.ts'
 * @import { RenderContext } from './messages.js'
 * @import { CardFlag, Screen, WatchItem } from './screens.js'
 */

/**
 * @typedef {Object} TelegramConfig
 * @property {string} token
 * @property {readonly number[]} chatIds chats that get the alerts and can use the bot
 * @property {string} explorerUrl
 * @property {string} webUrl          base URL of the contract pages, for the links of a card
 * @property {number} maxRescanBlocks largest range of one rescan, for the rescan screen
 * @property {number} questionTtlMs   time after which the bot does not wait for an answer
 */

/** @typedef {'watch' | 'label' | 'inspect' | 'contract' | 'threshold' | 'rescan'} QuestionKind */

/**
 * A question that a button asks.
 * @typedef {Object} Question
 * @property {QuestionKind} kind
 * @property {Address} [address] address that the question is about
 */

/**
 * An open question of a session: the next text of the user is the answer.
 * @typedef {Question & { userId: number, askedAt: number }} Pending
 */

/**
 * One use of the menu: from `/catracker` to the finish button. The session has one menu
 * message that each button and each answer changes.
 * @typedef {Object} Session
 * @property {number} chatId
 * @property {number | undefined} ownerId user who opened the menu
 * @property {number | undefined} menuMessageId undefined before the menu message is sent
 * @property {Set<number>} messageIds messages that the finish button deletes: the menu and
 *   the messages of the user that the bot could not delete at once
 * @property {Pending | undefined} pending
 * @property {boolean} showsRescan the menu shows a rescan in progress and waits for its result
 * @property {string | undefined} notice text that the next screen shows above itself, one time
 */

/**
 * What the bot does after a press of a button.
 * @typedef {Object} RouteResult
 * @property {Screen} [screen]      the next screen of the message
 * @property {string} [toast]       short notice over the chat
 * @property {Question} [question]  question that the message asks
 * @property {boolean} [showsRescan] the screen waits for the result of a rescan
 */

/** Pause between requests to a group: Telegram accepts ~20 messages per minute in a group. */
export const GROUP_SEND_INTERVAL_MS = 3000;
/** Pause between requests to a private chat. */
export const PRIVATE_SEND_INTERVAL_MS = 1000;

/** The only command of the bot: other bots of the same chat do not have it. */
export const OPEN_COMMAND = 'catracker';
const OPEN_COMMAND_RE = new RegExp(`^/${OPEN_COMMAND}(@\\w+)?$`, 'i');

/**
 * Text of each question and the screen that its cancel button opens.
 * @type {Record<QuestionKind, {text: string, back: (question: Question) => string}>}
 */
const QUESTIONS = {
  watch: {
    text: '👁 <b>Add to the watchlist</b>\n\nSend the address: a deployer wallet, a factory or a contract.\nYou can write a label after it: <code>0x… enemy main</code>',
    back: () => `${Action.watchlist}:0`,
  },
  label: {
    text: '✏️ <b>Label</b>\n\nSend the new label of the address.',
    back: ({ address }) => `${Action.watchEntry}:${address}`,
  },
  inspect: {
    text: '🔍 <b>Check a contract</b>\n\nSend the address of the contract.',
    back: () => Action.menu,
  },
  contract: {
    text: '➕ <b>Add a contract</b>\n\nSend the address of the contract. The bot adds it to the database, and the bytecode of new contracts is compared with it.\nYou can write a label after it: <code>0x… enemy bot v1</code>',
    back: () => `${Action.contracts}:0`,
  },
  threshold: {
    text: '✏️ <b>Similarity alert</b>\n\nSend the lowest match in percent that gives an alert: 1–100.',
    back: () => Action.settings,
  },
  rescan: {
    text: '✏️ <b>Rescan</b>\n\nSend the number of the latest blocks to scan again.',
    back: () => Action.rescan,
  },
};

/** @type {InlineKeyboardButton} */
const MENU_BUTTON = { text: '🏠 Menu', callback_data: Action.menu };

/**
 * Telegram does not change a message to the same text and buttons: it answers with this error.
 * @param {any} err
 */
const isNotModified = (err) => /message is not modified/i.test(String(err?.message ?? err));

/**
 * Tells if Telegram cannot change the message: the user deleted it or it is too old.
 * @param {any} err
 */
const isMessageGone = (err) =>
  /message to edit not found|message can't be edited|MESSAGE_ID_INVALID/i.test(
    String(err?.message ?? err),
  );

/**
 * Telegram side of the tracker: sends the alerts and gives the operator a menu of inline
 * buttons.
 *
 * The menu is one message. `/catracker` opens it, each button and each answer of the user
 * changes it, and the finish button deletes it with the messages that the user sent to the
 * bot. The bot reads no other text, so it can share a chat with other bots.
 *
 * Only the chats of `config.chatIds` get messages and can use the bot; any other chat gets its
 * chat ID as the answer to `/catracker`.
 */
export class TelegramAdapter {
  #bot;
  #config;
  #logger;
  #tracker;
  #watchlist;
  #settings;
  #follower;
  #contractStore;
  #trace;
  /** @type {Map<number, SendQueue>} */
  #queues = new Map();
  /** @type {Set<number>} chats outside of `chatIds` that already got their chat ID */
  #answeredStrangers = new Set();
  /** @type {Set<Session>} */
  #sessions = new Set();
  #startedAt = Date.now();

  /**
   * @param {Object} param
   * @param {TelegramConfig} param.config
   * @param {Logger} param.logger
   * @param {CreationTracker} param.tracker
   * @param {WatchlistStore} param.watchlist
   * @param {TrackerSettings} param.settings
   * @param {BlockFollower} param.follower
   * @param {ContractStore} param.contractStore
   * @param {{enabled: boolean, reason: string}} param.trace state of the inner creation scan
   * @param {TelegramBot} [param.bot]
   */
  constructor({
    config,
    logger,
    tracker,
    watchlist,
    settings,
    follower,
    contractStore,
    trace,
    bot,
  }) {
    // SendQueue repeats a request after 429: a repeat in the library would hide the pause from its log.
    // The polling starts in connect(), after the check of the token.
    this.#bot =
      bot ??
      new TelegramBot(config.token, {
        polling: { autoStart: false },
        request: { maxRetriesOn429: 0 },
      });
    this.#config = config;
    this.#logger = logger;
    this.#tracker = tracker;
    this.#watchlist = watchlist;
    this.#settings = settings;
    this.#follower = follower;
    this.#contractStore = contractStore;
    this.#trace = trace;
  }

  /**
   * Checks the bot token and starts to receive the updates of Telegram.
   * @returns {Promise<string>} user name of the bot
   * @throws if Telegram rejects the token or does not answer
   */
  async connect() {
    let me;
    try {
      me = await this.#bot.getMe();
    } catch (err) {
      const reason = /** @type {any} */ (err)?.message ?? err;
      throw new Error(`Telegram did not accept TG_BOT_TOKEN: ${reason}`, { cause: err });
    }
    await this.#bot.startPolling();
    this.#logger.info({ bot: me.username }, 'Telegram bot connected');
    return me.username ?? '';
  }

  start() {
    this.#bot.on('message', this.#handleMessage);
    this.#bot.on('callback_query', this.#handleCallbackQuery);
    this.#bot.on('polling_error', this.#handlePollingError);
    this.#tracker.on('ContractDetected', this.#handleContractDetected);
    this.#follower.on('ScanFailing', this.#handleScanFailing);
    this.#follower.on('ScanRecovered', this.#handleScanRecovered);
    this.#follower.on('BlocksSkipped', this.#handleBlocksSkipped);

    this.#bot
      .setMyCommands([{ command: OPEN_COMMAND, description: 'Contract creation tracker' }])
      .catch((err) => this.#logger.warn({ err }, 'Failed to set the bot commands'));
    if (this.#config.chatIds.length === 0) {
      this.#logger.warn(
        `TG_CHAT_IDS is empty: send /${OPEN_COMMAND} to the bot to get the chat ID`,
      );
    }
    const { mode, threshold } = this.#settings;
    this.#enqueueMessage(
      `🟢 <b>CA tracker started</b> · mode ${mode} · alert from ${threshold}% · ` +
        `watchlist ${this.#watchlist.size}\n/${OPEN_COMMAND} — menu`,
    );
    this.#logger.info('Telegram adapter started');
  }

  async stop() {
    this.#bot.removeListener('message', this.#handleMessage);
    this.#bot.removeListener('callback_query', this.#handleCallbackQuery);
    this.#bot.removeListener('polling_error', this.#handlePollingError);
    this.#tracker.off('ContractDetected', this.#handleContractDetected);
    this.#follower.off('ScanFailing', this.#handleScanFailing);
    this.#follower.off('ScanRecovered', this.#handleScanRecovered);
    this.#follower.off('BlocksSkipped', this.#handleBlocksSkipped);
    await this.#bot.stopPolling();
    this.#logger.info('Telegram adapter stopped');
  }

  /**
   * Sends a message immediately, not through the chat queue: for the messages before the
   * process exit. Logs a send error and does not throw.
   * @param {string} message
   * @param {number} [targetChatId] not set: all the chats
   */
  async sendMessageNow(message, targetChatId) {
    const chatIds = this.#config.chatIds.filter(
      (chatId) => !targetChatId || chatId === targetChatId,
    );
    await Promise.all(
      chatIds.map(async (chatId) => {
        try {
          await this.#bot.sendMessage(chatId, message, {
            parse_mode: 'HTML',
            link_preview_options: { is_disabled: true },
          });
        } catch (err) {
          this.#logger.error({ err, chatId, message }, 'Failed to send message');
        }
      }),
    );
  }

  // ── Alerts: new messages to all the chats ──

  /**
   * @param {number} chatId
   * @returns {SendQueue}
   */
  #queueOf(chatId) {
    let queue = this.#queues.get(chatId);
    if (!queue) {
      const intervalMs = chatId < 0 ? GROUP_SEND_INTERVAL_MS : PRIVATE_SEND_INTERVAL_MS;
      queue = new SendQueue({ intervalMs, logger: this.#logger });
      this.#queues.set(chatId, queue);
    }
    return queue;
  }

  /**
   * Puts a message into the queues of all the chats. A long message goes as several
   * messages; the buttons go with the last one. Logs a send error.
   * @param {string} message
   * @param {InlineKeyboardMarkup} [keyboard]
   */
  #enqueueMessage(message, keyboard) {
    const parts = splitMessage(message);
    for (const chatId of this.#config.chatIds) {
      parts.forEach((part, i) => {
        const isLast = i === parts.length - 1;
        this.#queueOf(chatId)
          .send(() =>
            this.#bot.sendMessage(chatId, part, {
              parse_mode: 'HTML',
              link_preview_options: { is_disabled: true },
              ...(keyboard && isLast ? { reply_markup: keyboard } : {}),
            }),
          )
          .catch((err) => {
            this.#logger.error({ err, chatId, message: part }, 'Failed to send message');
          });
      });
    }
  }

  /** @param {ContractReport} report */
  #handleContractDetected = (report) => {
    const { text, keyboard } = this.#cardOf(report, 'a');
    this.#enqueueMessage(text, keyboard);
  };

  /** @param {{failures: number, error: string}} failure */
  #handleScanFailing = ({ failures, error }) => {
    this.#enqueueMessage(
      `⚠️ <b>Block scan fails</b>: ${failures} times in a row\n` +
        `<code>${escapeHtml(error.slice(0, 300))}</code>\nThe tracker tries again.`,
    );
  };

  #handleScanRecovered = () => {
    this.#enqueueMessage('✅ Block scan works again');
  };

  /** @param {{from: number, to: number}} range */
  #handleBlocksSkipped = ({ from, to }) => {
    this.#enqueueMessage(
      `⚠️ Blocks ${from}–${to} were not scanned: the tracker was stopped for too long`,
    );
  };

  /** @param {Error} err */
  #handlePollingError = (err) => {
    this.#logger.warn({ reason: err.message }, 'Telegram polling error');
  };

  // ── Sessions: one menu message that changes ──

  /**
   * Changes a message to a screen.
   * @param {number} chatId
   * @param {number} messageId
   * @param {Screen} screen
   * @throws if Telegram rejects the change; not if the message already shows the screen
   */
  async #editMessage(chatId, messageId, screen) {
    try {
      await this.#bot.editMessageText(screen.text, {
        chat_id: chatId,
        message_id: messageId,
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        ...(screen.keyboard ? { reply_markup: screen.keyboard } : {}),
      });
    } catch (err) {
      if (!isNotModified(err)) throw err;
    }
  }

  /**
   * Shows a screen in the menu message of a session. Sends the menu message if the session
   * has none, or if Telegram cannot change it any more.
   * @param {Session} session
   * @param {Screen} screen
   */
  async #showScreen(session, screen) {
    const text = session.notice ? `${session.notice}\n\n${screen.text}` : screen.text;
    session.notice = undefined;
    session.showsRescan = false;

    if (session.menuMessageId !== undefined) {
      try {
        await this.#editMessage(session.chatId, session.menuMessageId, { ...screen, text });
        return;
      } catch (err) {
        if (!isMessageGone(err)) throw err;
        session.messageIds.delete(session.menuMessageId);
      }
    }
    const sent = await this.#bot.sendMessage(session.chatId, text, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      ...(screen.keyboard ? { reply_markup: screen.keyboard } : {}),
    });
    session.menuMessageId = sent.message_id;
    session.messageIds.add(sent.message_id);
  }

  /**
   * Deletes a message of the user that the bot read. A bot in a group can delete the
   * messages of users only as an administrator: after a failure the message stays for the
   * finish button.
   * @param {Session} session
   * @param {number} messageId
   */
  async #deleteUserMessage(session, messageId) {
    session.messageIds.add(messageId);
    try {
      await this.#bot.deleteMessage(session.chatId, messageId);
      session.messageIds.delete(messageId);
    } catch (err) {
      this.#logger.debug({ err, messageId }, 'Failed to delete a user message');
    }
  }

  /**
   * Opens a session for `/catracker`. An earlier session of the same user in the chat is
   * finished first, so the user has one menu.
   * @param {Message} msg
   */
  async #openSession(msg) {
    const chatId = msg.chat.id;
    const userId = msg.from?.id;
    for (const earlier of this.#sessions) {
      if (earlier.chatId === chatId && earlier.ownerId === userId) {
        await this.#closeSession(earlier);
      }
    }
    /** @type {Session} */
    const session = {
      chatId,
      ownerId: userId,
      menuMessageId: undefined,
      messageIds: new Set(),
      pending: undefined,
      showsRescan: false,
      notice: undefined,
    };
    this.#sessions.add(session);
    this.#deleteUserMessage(session, msg.message_id);
    await this.#showScreen(session, this.#mainScreen());
  }

  /**
   * Finishes a session: deletes its menu message and the messages of the user that are left.
   * @param {Session} session
   */
  async #closeSession(session) {
    this.#sessions.delete(session);
    await Promise.all(
      [...session.messageIds].map((messageId) =>
        this.#bot
          .deleteMessage(session.chatId, messageId)
          .catch((err) => this.#logger.debug({ err, messageId }, 'Failed to delete a message')),
      ),
    );
  }

  /**
   * Returns the session of a menu message. A menu message of an earlier run of the process
   * has no session: it gets a new one, so its buttons and the finish button still work.
   * @param {number} chatId
   * @param {number} messageId
   * @param {number} userId user who pressed the button
   * @returns {Session}
   */
  #sessionOfMessage(chatId, messageId, userId) {
    for (const session of this.#sessions) {
      if (session.chatId === chatId && session.menuMessageId === messageId) return session;
    }
    /** @type {Session} */
    const session = {
      chatId,
      ownerId: userId,
      menuMessageId: messageId,
      messageIds: new Set([messageId]),
      pending: undefined,
      showsRescan: false,
      notice: undefined,
    };
    this.#sessions.add(session);
    return session;
  }

  /**
   * Returns the session that waits for a text of the user.
   * @param {number} chatId
   * @param {number} userId
   * @returns {Session | undefined}
   */
  #sessionAwaiting(chatId, userId) {
    const deadline = Date.now() - this.#config.questionTtlMs;
    for (const session of this.#sessions) {
      const { pending } = session;
      if (session.chatId !== chatId || pending?.userId !== userId) continue;
      if (pending.askedAt >= deadline) return session;
      session.pending = undefined;
    }
    return undefined;
  }

  // ── Screens with their data ──

  /** @returns {RenderContext} */
  #createContext() {
    return {
      explorerUrl: this.#config.explorerUrl,
      webUrl: this.#config.webUrl,
      getLabel: (address) =>
        this.#watchlist.get(address)?.label ||
        this.#contractStore.get(toAddress(address))?.label ||
        '',
      now: Date.now(),
    };
  }

  /** @returns {Screen} */
  #mainScreen() {
    return buildMainScreen({
      settings: this.#settings.values,
      watchCount: this.#watchlist.size,
      contractCount: this.#contractStore.count().kept,
      trace: this.#trace,
    });
  }

  /**
   * @param {WatchEntry} entry
   * @returns {WatchItem}
   */
  #watchItemOf(entry) {
    const contracts = this.#contractStore.listByParty(entry.address);
    return {
      entry,
      contractCount: contracts.length,
      lastBlockTime: contracts[0]?.blockTime ?? 0,
    };
  }

  /**
   * @param {number} [page]
   * @returns {Screen}
   */
  #watchlistScreen(page = 0) {
    const items = this.#watchlist.list().map((entry) => this.#watchItemOf(entry));
    return buildWatchlistScreen(items, page, this.#createContext());
  }

  /**
   * @param {string} address
   * @returns {Screen | undefined} undefined if the address is not on the watchlist
   */
  #watchEntryScreen(address) {
    const entry = this.#watchlist.get(address);
    return entry && buildWatchEntryScreen(this.#watchItemOf(entry), this.#createContext());
  }

  /**
   * Builds the list of the kept contracts, or of the contracts of one address.
   * @param {number} [page]
   * @param {Address} [party]
   * @returns {Screen}
   */
  #contractsScreen(page = 0, party = undefined) {
    const context = this.#createContext();
    const contracts = this.#contractStore.listRecent({
      limit: PAGE_SIZE + 1,
      offset: page * PAGE_SIZE,
      party,
      keptOnly: !party,
    });
    if (!party) {
      return buildContractListScreen(
        {
          title:
            '🗂 <b>Contracts</b>\n' +
            'The bytecode of each new contract is compared with these contracts.',
          emptyText: 'No contracts yet. Add one by hand, or watch an address and wait.',
          contracts,
          page,
          action: Action.contracts,
          footer: [{ text: '➕ Add contract', callback_data: Action.contractPrompt }, MENU_BUTTON],
        },
        context,
      );
    }
    return buildContractListScreen(
      {
        title: `🗂 <b>Contracts of ${escapeHtml(context.getLabel(party) || party)}</b>`,
        emptyText: 'No contracts of this address are recorded.',
        contracts,
        page,
        action: Action.watchContracts,
        argument: party,
        footer: this.#watchlist.has(party)
          ? [{ text: '⬅️ Back', callback_data: `${Action.watchEntry}:${party}` }, MENU_BUTTON]
          : [MENU_BUTTON],
      },
      context,
    );
  }

  /**
   * @param {ContractReport} report
   * @param {CardFlag} flag
   * @returns {Screen}
   */
  #cardOf(report, flag) {
    const { txFrom } = report.contract;
    return buildContractScreen(
      report,
      { flag, isSenderWatched: txFrom !== '' && this.#watchlist.has(txFrom) },
      this.#createContext(),
    );
  }

  /**
   * @param {Address} address
   * @param {CardFlag} flag
   * @returns {Promise<Screen | undefined>} undefined if the address has no code
   */
  async #cardScreen(address, flag) {
    const report = await this.#tracker.inspect(address);
    return report ? this.#cardOf(report, flag) : undefined;
  }

  /** @returns {Screen} */
  #settingsScreen() {
    return buildSettingsScreen(this.#settings.values, this.#trace);
  }

  /** @returns {Screen} */
  #statusScreen() {
    return buildStatusScreen(
      {
        settings: this.#settings.values,
        follower: this.#follower.getStatus(),
        trace: this.#trace,
        watchCount: this.#watchlist.size,
        referenceCodeCount: this.#tracker.referenceCodeCount,
        counts: this.#contractStore.count(),
        startedAt: this.#startedAt,
      },
      Date.now(),
    );
  }

  // ── Actions of the answers ──

  /**
   * @param {string} address
   * @param {string} label
   * @param {number} userId
   * @returns {Screen}
   */
  #watch(address, label, userId) {
    const result = this.#watchlist.add({ address, label, addedBy: `tg:${userId}` });
    if (!result.ok) return buildNoteScreen(`❌ ${result.reason}`, RetryButton.watch);
    return /** @type {Screen} */ (this.#watchEntryScreen(result.entry.address));
  }

  /**
   * @param {string} address
   * @param {string} label
   * @returns {Promise<Screen>}
   */
  async #addContract(address, label) {
    if (!ADDRESS_RE.test(address)) {
      return buildNoteScreen('❌ invalid address', RetryButton.contract);
    }
    const result = await this.#tracker.addContract(toAddress(address), label);
    if (!result.ok) return buildNoteScreen(`❌ ${result.reason}`, RetryButton.contract);
    return /** @type {Screen} */ (await this.#cardScreen(result.contract.address, 'n'));
  }

  /**
   * @param {string} address
   * @returns {Promise<Screen>}
   */
  async #inspect(address) {
    if (!ADDRESS_RE.test(address)) {
      return buildNoteScreen('❌ invalid address', RetryButton.inspect);
    }
    const screen = await this.#cardScreen(toAddress(address), 'n');
    return (
      screen ??
      buildNoteScreen(
        '❌ the address has no code: it is a wallet or a destroyed contract',
        RetryButton.inspect,
      )
    );
  }

  /**
   * @param {string} value percent, with or without `%`
   * @returns {Screen}
   */
  #setThreshold(value) {
    const result = this.#settings.setThreshold(Number(value.replace('%', '')));
    return result.ok
      ? this.#settingsScreen()
      : buildNoteScreen(`❌ ${result.reason}`, RetryButton.threshold);
  }

  /**
   * Starts a rescan for a session. When the rescan ends, its result goes to the menu message:
   * at once if the message still shows the rescan, or above the next screen if the user went
   * to another screen. A finished session gets nothing: the alerts are in the chat.
   * @param {number} blockCount
   * @param {Session} session
   * @returns {Promise<RouteResult>}
   */
  async #startRescan(blockCount, session) {
    const running = this.#follower.rescan(blockCount);
    // an invalid request settles before the next turn of the queue; a real rescan takes longer
    const quick = await Promise.race([running, setImmediate()]);
    if (quick && !quick.ok) {
      return { screen: buildNoteScreen(`❌ ${quick.reason}`, RetryButton.rescan) };
    }

    running
      .then(async (result) => {
        if (!this.#sessions.has(session)) return;
        const lines = result.ok
          ? [
              `✅ <b>Rescan done</b>: ${formatNumber(result.blocks)} blocks · ${result.detected} new alerts`,
            ]
          : [`❌ Rescan: ${result.reason}`];
        if (result.ok && result.failedBlocks > 0) {
          lines.push(`⚠️ ${result.failedBlocks} blocks failed`);
        }
        if (result.ok && result.partialBlocks > 0) {
          lines.push(
            `⚠️ ${formatNumber(result.partialBlocks)} blocks are too old for a trace on this node: only direct deploys were read there.`,
          );
        }
        if (session.showsRescan) await this.#showScreen(session, buildNoteScreen(lines.join('\n')));
        else session.notice = lines.join('\n');
      })
      .catch((err) => this.#logger.error({ err }, 'Failed to show the rescan result'));
    return {
      toast: 'Rescan started',
      showsRescan: true,
      screen: buildNoteScreen(
        `🔄 Rescan of ${formatNumber(blockCount)} blocks is in progress.\nThe result comes to this message.`,
      ),
    };
  }

  /**
   * Handlers of the answers to the questions, by the kind of the question.
   * @type {Record<QuestionKind, (text: string, pending: Pending, session: Session) => Promise<RouteResult | Screen> | RouteResult | Screen>}
   */
  #answers = {
    watch: (text, { userId }) => {
      const [address, ...labelWords] = text.split(/\s+/);
      return this.#watch(address, labelWords.join(' '), userId);
    },

    label: (text, { address, userId }) => this.#watch(address ?? '', text, userId),

    inspect: (text) => this.#inspect(text.split(/\s+/)[0]),

    contract: (text) => {
      const [address, ...labelWords] = text.split(/\s+/);
      return this.#addContract(address, labelWords.join(' '));
    },

    threshold: (text) => this.#setThreshold(text),

    rescan: (text, _pending, session) =>
      this.#startRescan(Number(text.replaceAll(/[\s,_]/g, '')), session),
  };

  // ── Messages of the chat ──

  /** @param {Message} msg */
  #handleMessage = async (msg) => {
    const chatId = msg.chat.id;
    const text = msg.text?.trim();
    if (!text) return;
    const isOpenCommand = OPEN_COMMAND_RE.test(text.split(/\s+/)[0]);

    if (!this.#config.chatIds.includes(chatId)) {
      if (isOpenCommand) this.#answerStranger(chatId);
      return;
    }
    if (msg.date * 1000 < this.#startedAt - 1000) {
      this.#logger.info({ msgDate: msg.date }, 'Ignoring old message');
      return;
    }

    try {
      if (isOpenCommand) {
        await this.#openSession(msg);
        return;
      }
      // any other text is for the bot only as the answer to its open question
      const userId = msg.from?.id;
      const session = userId === undefined ? undefined : this.#sessionAwaiting(chatId, userId);
      if (session?.pending) await this.#handleAnswer(session, session.pending, text, msg);
    } catch (err) {
      this.#logger.error({ err, text }, 'Message handling failed');
    }
  };

  /**
   * Takes a text as the answer to the open question of a session and shows the result in
   * the menu message. The message of the user is deleted: its text is in the result if the
   * answer is wrong.
   * @param {Session} session
   * @param {Pending} pending
   * @param {string} text
   * @param {Message} msg
   */
  async #handleAnswer(session, pending, text, msg) {
    session.pending = undefined;
    this.#deleteUserMessage(session, msg.message_id);

    /** @type {RouteResult} */
    let result;
    try {
      const answer = await this.#answers[pending.kind](text, pending, session);
      result = 'text' in answer ? { screen: answer } : answer;
    } catch (err) {
      // an answer reads the node and the database: its failure must not stop the tracker
      this.#logger.error({ err, kind: pending.kind }, 'Answer handling failed');
      const reason = String(/** @type {any} */ (err)?.shortMessage ?? err).slice(0, 300);
      result = { screen: buildNoteScreen(`❌ Failed: <code>${escapeHtml(reason)}</code>`) };
    }
    if (!result.screen) return;
    const isRejected = result.screen.text.startsWith('❌');
    const screen = isRejected
      ? {
          ...result.screen,
          text: `${result.screen.text}\n\nYour answer: <code>${escapeHtml(text.slice(0, 200))}</code>`,
        }
      : result.screen;
    await this.#showScreen(session, screen);
    session.showsRescan = result.showsRescan ?? false;
  }

  /**
   * Tells a chat outside of `chatIds` its ID, one time per process.
   * @param {number} chatId
   */
  #answerStranger(chatId) {
    if (this.#answeredStrangers.has(chatId)) return;
    this.#answeredStrangers.add(chatId);
    this.#logger.warn({ chatId }, 'Command from a chat that is not in TG_CHAT_IDS');
    this.#bot
      .sendMessage(
        chatId,
        `⛔ This chat is not authorized.\nChat ID: <code>${chatId}</code>\n` +
          'Add it to <code>TG_CHAT_IDS</code> in the .env file and restart the tracker.',
        { parse_mode: 'HTML' },
      )
      .catch((err) => this.#logger.warn({ err, chatId }, 'Failed to answer a stranger'));
  }

  // ── Buttons ──

  /** @param {CallbackQuery} query */
  #handleCallbackQuery = async (query) => {
    const chatId = query.message?.chat.id;
    const messageId = query.message?.message_id;
    const data = query.data ?? '';
    try {
      if (
        chatId === undefined ||
        messageId === undefined ||
        !this.#config.chatIds.includes(chatId)
      ) {
        await this.#bot.answerCallbackQuery(query.id, { text: 'Unauthorized' });
        return;
      }
      const [action, argument = '', flag = ''] = data.split(':');
      const route = this.#routes[action];
      if (!route && action !== Action.finish) {
        await this.#bot.answerCallbackQuery(query.id, { text: 'Unknown button' });
        return;
      }

      // a button of an alert changes the alert itself: an alert is not a menu
      if (flag === 'a') {
        const result = await route(argument, flag, query);
        if (result.screen) await this.#editMessage(chatId, messageId, result.screen);
        await this.#bot.answerCallbackQuery(query.id, result.toast ? { text: result.toast } : {});
        return;
      }

      const session = this.#sessionOfMessage(chatId, messageId, query.from.id);
      // a press of any button cancels the open question
      session.pending = undefined;
      if (action === Action.finish) {
        await this.#closeSession(session);
        await this.#bot.answerCallbackQuery(query.id, { text: 'Finished' });
        return;
      }

      const result = await route(argument, flag, query, session);
      if (result.question) {
        const { text, back } = QUESTIONS[result.question.kind];
        const hint = chatId < 0 ? '\n\nIn a group: send it as a reply to this message.' : '';
        session.pending = { ...result.question, userId: query.from.id, askedAt: Date.now() };
        await this.#showScreen(session, buildPromptScreen(text + hint, back(result.question)));
      }
      if (result.screen) {
        await this.#showScreen(session, result.screen);
        session.showsRescan = result.showsRescan ?? false;
      }
      await this.#bot.answerCallbackQuery(query.id, result.toast ? { text: result.toast } : {});
    } catch (err) {
      this.#logger.error({ err, data }, 'Callback query failed');
      await this.#bot
        .answerCallbackQuery(query.id, { text: 'Failed. See the log.' })
        .catch(() => {});
    }
  };

  /**
   * Changes the contracts or the watchlist from a contract card and builds the card again.
   * @param {string} argument contract address
   * @param {string} flag
   * @param {(address: Address) => Promise<string> | string} change returns the notice
   * @returns {Promise<RouteResult>}
   */
  async #changeCard(argument, flag, change) {
    if (!ADDRESS_RE.test(argument)) return { toast: 'Invalid address' };
    const address = toAddress(argument);
    const toast = await change(address);
    const screen = await this.#cardScreen(address, flag === 'a' ? 'a' : 'n');
    return { toast, screen };
  }

  /**
   * Handlers of the buttons by the action of the callback data. A button of an alert has no
   * session.
   * @type {Record<string, (argument: string, flag: string, query: CallbackQuery, session?: Session) => Promise<RouteResult> | RouteResult>}
   */
  #routes = {
    [Action.menu]: () => ({ screen: this.#mainScreen() }),

    [Action.watchlist]: (page) => ({ screen: this.#watchlistScreen(Number(page) || 0) }),

    [Action.watchEntry]: (address) => {
      const screen = this.#watchEntryScreen(address);
      return screen
        ? { screen }
        : { toast: 'The address is not on the watchlist', screen: this.#watchlistScreen() };
    },

    [Action.watchPrompt]: () => ({ question: { kind: 'watch' } }),

    [Action.watchConfirmRemove]: (address) => {
      const entry = this.#watchlist.get(address);
      return entry
        ? { screen: buildRemoveConfirmScreen(this.#watchItemOf(entry)) }
        : { toast: 'The address is not on the watchlist', screen: this.#watchlistScreen() };
    },

    [Action.watchRemove]: (address) => {
      const result = this.#watchlist.remove(address);
      return {
        toast: result.ok ? 'Removed from the watchlist' : result.reason,
        screen: this.#watchlistScreen(),
      };
    },

    [Action.watchRemoveAll]: (address) => {
      const result = this.#watchlist.remove(address);
      if (!result.ok) return { toast: result.reason, screen: this.#watchlistScreen() };
      const deleted = this.#tracker.removeContractsOf(toAddress(address));
      return {
        toast: `Removed with ${deleted} contracts`,
        screen: this.#watchlistScreen(),
      };
    },

    [Action.watchLabelPrompt]: (address) =>
      this.#watchlist.has(address)
        ? { question: { kind: 'label', address: toAddress(address) } }
        : { toast: 'The address is not on the watchlist' },

    [Action.watchContracts]: (address, page) =>
      ADDRESS_RE.test(address)
        ? { screen: this.#contractsScreen(Number(page) || 0, toAddress(address)) }
        : { toast: 'Invalid address' },

    [Action.contracts]: (page) => ({ screen: this.#contractsScreen(Number(page) || 0) }),

    [Action.contract]: async (address) => {
      if (!ADDRESS_RE.test(address)) return { toast: 'Invalid address' };
      const screen = await this.#cardScreen(toAddress(address), 'n');
      return screen ? { screen } : { toast: 'This address has no code: it is not a contract' };
    },

    [Action.inspectPrompt]: () => ({ question: { kind: 'inspect' } }),

    [Action.contractPrompt]: () => ({ question: { kind: 'contract' } }),

    [Action.contractAdd]: (argument, flag) =>
      this.#changeCard(argument, flag, async (address) => {
        const result = await this.#tracker.addContract(address);
        return result.ok ? 'Added: new bytecode is compared with it' : result.reason;
      }),

    [Action.contractRemove]: async (argument, flag) => {
      const result = await this.#changeCard(argument, flag, (address) => {
        const removal = this.#tracker.removeContract(address);
        return removal.ok ? 'Contract removed' : removal.reason;
      });
      // a removed contract without runtime code has no card: the menu goes back to the list
      if (!result.screen && flag !== 'a') result.screen = this.#contractsScreen();
      return result;
    },

    [Action.watchDeployer]: (argument, flag, query) =>
      this.#changeCard(argument, flag, (address) => {
        const deployer = this.#contractStore.get(address)?.txFrom;
        if (!deployer) return 'The deployer of this contract is not recorded';
        const result = this.#watchlist.add({
          address: deployer,
          addedBy: `tg:${query.from.id}`,
        });
        return result.ok ? 'The deployer is on the watchlist' : result.reason;
      }),

    [Action.settings]: () => ({ screen: this.#settingsScreen() }),

    [Action.setMode]: (mode) => {
      const result = this.#settings.setMode(mode);
      return { toast: result.ok ? `Mode: ${mode}` : result.reason, screen: this.#settingsScreen() };
    },

    [Action.setThreshold]: (value) => {
      const result = this.#settings.setThreshold(Number(value));
      return {
        toast: result.ok ? `Alert from ${value}%` : result.reason,
        screen: this.#settingsScreen(),
      };
    },

    [Action.thresholdPrompt]: () => ({ question: { kind: 'threshold' } }),

    [Action.status]: () => ({ toast: 'Updated', screen: this.#statusScreen() }),

    [Action.rescan]: () => ({ screen: buildRescanScreen(this.#config.maxRescanBlocks) }),

    [Action.rescanRun]: (value, _flag, _query, session) =>
      session ? this.#startRescan(Number(value), session) : { toast: 'Open the menu first' },

    [Action.rescanPrompt]: () => ({ question: { kind: 'rescan' } }),
  };
}
