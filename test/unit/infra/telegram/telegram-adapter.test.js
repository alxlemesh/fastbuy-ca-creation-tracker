/* eslint-disable camelcase */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { CreationTracker } from '#src/app/creation-tracker.js';
import { TrackerSettings } from '#src/app/tracker-settings.js';
import { createContractStore } from '#src/infra/db/contract-store.js';
import { initDB } from '#src/infra/db/db.js';
import { createKeyValueStore } from '#src/infra/db/key-value-store.js';
import { WatchlistStore } from '#src/infra/db/watchlist-store.js';
import { GROUP_SEND_INTERVAL_MS, TelegramAdapter } from '#src/infra/telegram/telegram-adapter.js';
import { createTestCode, extendTestCode, hashTestCode } from '#test/_support/factories/bytecode.js';
import { createTestCreation, createTestScan } from '#test/_support/factories/creation.js';
import {
  CONTRACT_A,
  CONTRACT_B,
  DEPLOYER,
  OTHER_DEPLOYER,
} from '#test/_support/fixtures/addresses.js';
import { createRecordingLogger } from '#test/_support/mocks/logger.js';

/**
 * @import { Address, Hex, TrackerMode } from '#src/app/domain/types.ts'
 */

const CHAT_ID = -100;
const PRIVATE_CHAT_ID = 42;
const STRANGER_CHAT_ID = 555;
const USER_ID = 7;
const OTHER_USER_ID = 8;
/** ID of the `/catracker` message of the user. */
const COMMAND_MESSAGE_ID = 500;
/** ID of an alert or of a menu of an earlier run: the mock bot never gives it to a new message. */
const FOREIGN_MESSAGE_ID = 900;
const NOW = 1_700_000_000_000;
const QUESTION_TTL_MS = 600_000;
const CODE = createTestCode({ length: 4000 });
const CODE_V2 = extendTestCode(CODE, 200);

/** Gives the turn to the queue: setImmediate is real, the timers and Date are fake. */
const flush = () => setImmediate();

/** Lets the chat queue send all the waiting messages. */
const drain = async () => {
  for (let i = 0; i < 6; i++) {
    await flush();
    mock.timers.tick(GROUP_SEND_INTERVAL_MS);
  }
  await flush();
};

const createMockBot = () => {
  let messageId = 0;
  let userMessageId = 1000;
  return Object.assign(new EventEmitter(), {
    /** @returns {number} ID for the next message of a user */
    nextUserMessageId: () => ++userMessageId,
    sendMessage: mock.fn(async () => ({ message_id: ++messageId })),
    editMessageText: mock.fn(async () => true),
    deleteMessage: mock.fn(async () => true),
    getMe: mock.fn(async () => ({ username: 'tracker_bot' })),
    startPolling: mock.fn(async () => {}),
    setMyCommands: mock.fn(async () => true),
    answerCallbackQuery: mock.fn(async () => true),
    stopPolling: mock.fn(async () => {}),
  });
};

/** @typedef {ReturnType<typeof createMockBot>} MockBot */

const createMockFollower = () =>
  Object.assign(new EventEmitter(), {
    getStatus: () => ({
      head: 105,
      cursor: 100,
      failures: 0,
      lastError: undefined,
      lastScanAt: NOW,
      partialBlocks: 0,
      rescanning: false,
    }),
    rescan: mock.fn(
      /** @returns {Promise<any>} */
      async (/** @type {number} */ blocks) => ({
        ok: true,
        blocks,
        failedBlocks: 0,
        partialBlocks: 3,
        detected: 2,
      }),
    ),
  });

/**
 * @param {any} options options of sendMessage or editMessageText
 * @returns {string[]} callback data of the inline buttons
 */
const callbacksOf = (options) =>
  (options?.reply_markup?.inline_keyboard ?? [])
    .flat()
    .map((/** @type {{callback_data: string}} */ it) => it.callback_data);

/**
 * @param {MockBot} bot
 * @returns {{chatId: number, text: string, options: any, callbacks: string[]}[]} new messages
 */
const sentMessages = (bot) =>
  bot.sendMessage.mock.calls.map((call) => {
    const [chatId, text, options] = /** @type {any[]} */ (call.arguments);
    return { chatId, text, options, callbacks: callbacksOf(options) };
  });

/**
 * @param {MockBot} bot
 * @returns {{text: string, messageId: number, callbacks: string[]}[]} changes of messages
 */
const edits = (bot) =>
  bot.editMessageText.mock.calls.map((call) => {
    const [text, options] = /** @type {any[]} */ (call.arguments);
    return { text, messageId: options.message_id, callbacks: callbacksOf(options) };
  });

/**
 * @param {MockBot} bot
 * @returns {number[]} IDs of the messages that the bot deleted
 */
const deletedIds = (bot) =>
  bot.deleteMessage.mock.calls.map((call) => /** @type {any[]} */ (call.arguments)[1]);

/**
 * @param {MockBot} bot
 * @returns {(string | undefined)[]} notices of the answered button presses
 */
const toasts = (bot) =>
  bot.answerCallbackQuery.mock.calls.map((call) => /** @type {any[]} */ (call.arguments)[1]?.text);

/**
 * Starts the adapter on real stores in memory and waits for the start notice.
 * @param {Object} [param]
 * @param {TrackerMode} [param.mode]
 * @param {boolean} [param.traceEnabled]
 * @param {Record<Address, Hex>} [param.chainCodes]
 */
const startAdapter = async ({ mode = 'watchlist', traceEnabled = true, chainCodes = {} } = {}) => {
  const logger = createRecordingLogger();
  const db = initDB({ path: ':memory:' }, logger);
  const contractStore = createContractStore(db);
  const watchlist = new WatchlistStore(db);
  const settings = new TrackerSettings({
    store: createKeyValueStore(db),
    defaults: { mode, threshold: 80 },
  });
  const tracker = new CreationTracker({
    store: contractStore,
    watchlist,
    settings,
    readCode: async (address) => chainCodes[address] ?? '0x',
    hashCode: hashTestCode,
    config: { maxMatches: 3, minMatchScore: 0.2, minShingles: 100 },
    logger,
  });
  tracker.start();
  const bot = createMockBot();
  const follower = createMockFollower();
  const adapter = new TelegramAdapter({
    config: {
      token: 'test',
      chatIds: [CHAT_ID, PRIVATE_CHAT_ID],
      explorerUrl: 'https://bscscan.com',
      webUrl: 'http://203.0.113.5:9999',
      maxRescanBlocks: 50_000,
      questionTtlMs: QUESTION_TTL_MS,
    },
    logger,
    tracker,
    watchlist,
    settings,
    follower: /** @type {any} */ (follower),
    contractStore,
    trace: { enabled: traceEnabled, reason: traceEnabled ? '' : 'the node has no debug_trace API' },
    bot: /** @type {any} */ (bot),
  });
  adapter.start();
  await drain();
  const startMessages = sentMessages(bot);
  bot.sendMessage.mock.resetCalls();
  return {
    adapter,
    bot,
    follower,
    tracker,
    watchlist,
    settings,
    contractStore,
    logger,
    startMessages,
  };
};

/**
 * Sends a text of a user to the adapter and waits for the result.
 * @param {MockBot} bot
 * @param {string} text
 * @param {Object} [param]
 * @param {number} [param.chatId]
 * @param {number} [param.userId]
 * @param {number} [param.messageId]
 * @param {number} [param.date] unix time, seconds; not set: the current time of the test
 * @returns {Promise<number>} ID of the message of the user
 */
const receive = async (
  bot,
  text,
  { chatId = CHAT_ID, userId = USER_ID, messageId = bot.nextUserMessageId(), date } = {},
) => {
  bot.emit('message', {
    message_id: messageId,
    chat: { id: chatId },
    from: { id: userId },
    date: date ?? Date.now() / 1000,
    text,
  });
  await drain();
  return messageId;
};

/**
 * @param {MockBot} bot
 * @param {number} index index of the sendMessage call; negative counts from the last one
 * @returns {Promise<number>} ID that the mock bot gave to the sent message
 */
const sentMessageId = async (bot, index) => {
  const call = bot.sendMessage.mock.calls.at(index);
  assert.ok(call, 'the bot sent no message');
  const sent = /** @type {{message_id: number}} */ (await call.result);
  return sent.message_id;
};

/**
 * Opens the menu with `/catracker` and forgets the calls of the opening.
 * @param {MockBot} bot
 * @param {{chatId?: number, userId?: number}} [options]
 * @returns {Promise<number>} ID of the menu message
 */
const openMenu = async (bot, options = {}) => {
  await receive(bot, '/catracker', { ...options, messageId: COMMAND_MESSAGE_ID });
  const menuMessageId = await sentMessageId(bot, -1);
  bot.sendMessage.mock.resetCalls();
  bot.deleteMessage.mock.resetCalls();
  return menuMessageId;
};

/**
 * Presses an inline button of a message and waits for the result.
 * @param {MockBot} bot
 * @param {string} data callback data of the button
 * @param {number} messageId message of the button
 * @param {{chatId?: number, userId?: number}} [options]
 */
const press = async (bot, data, messageId, { chatId = CHAT_ID, userId = USER_ID } = {}) => {
  bot.emit('callback_query', {
    id: 'q1',
    from: { id: userId },
    message: { chat: { id: chatId }, message_id: messageId },
    data,
  });
  await drain();
};

describe('TelegramAdapter', () => {
  beforeEach(() => {
    mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: NOW });
  });

  afterEach(() => {
    mock.timers.reset();
  });

  describe('start', () => {
    it('sends a short notice without a menu and sets the one command', async () => {
      const { bot, startMessages } = await startAdapter({ mode: 'all' });

      assert.deepEqual(startMessages.map((it) => it.chatId).sort(), [CHAT_ID, PRIVATE_CHAT_ID]);
      assert.match(startMessages[0].text, /CA tracker started<\/b> · mode all/);
      assert.match(startMessages[0].text, /\/catracker — menu/);
      assert.deepEqual(startMessages[0].callbacks, []);
      assert.deepEqual(/** @type {any[]} */ (bot.setMyCommands.mock.calls[0].arguments)[0], [
        { command: 'catracker', description: 'Contract creation tracker' },
      ]);
    });
  });

  describe('connect', () => {
    it('starts the polling after Telegram accepts the token', async () => {
      const { adapter, bot } = await startAdapter();

      const botName = await adapter.connect();

      assert.equal(botName, 'tracker_bot');
      assert.equal(bot.startPolling.mock.callCount(), 1);
    });

    it('throws and does not start the polling if Telegram rejects the token', async () => {
      const { adapter, bot } = await startAdapter();
      bot.getMe.mock.mockImplementation(async () => {
        throw new Error('ETELEGRAM: 401 Unauthorized');
      });

      await assert.rejects(adapter.connect(), /did not accept TG_BOT_TOKEN: ETELEGRAM: 401/);
      assert.equal(bot.startPolling.mock.callCount(), 0);
    });
  });

  describe('removed features', () => {
    it('sends no digest of the creations that gave no alert', async () => {
      const { bot, tracker } = await startAdapter({ mode: 'all' });

      tracker.handleBlock(createTestScan([createTestCreation({ code: CODE })]));
      mock.timers.tick(600_000);
      await drain();

      assert.deepEqual(sentMessages(bot), []);
    });

    it('does not know the buttons of the feed and of the comparison', async () => {
      const { bot } = await startAdapter();
      const menuMessageId = await openMenu(bot);

      await press(bot, 'sf:on', menuMessageId);
      await press(bot, 'cc', menuMessageId);

      assert.deepEqual(toasts(bot), ['Unknown button', 'Unknown button']);
      assert.deepEqual(edits(bot), []);
    });
  });

  describe('alerts', () => {
    /** Records a contract of the watched deployer and a similar one of an unknown deployer. */
    const startWithSimilarAlert = async (/** @type {Record<Address, Hex>} */ chainCodes = {}) => {
      const context = await startAdapter({ mode: 'all', chainCodes });
      context.watchlist.add({ address: DEPLOYER, label: 'enemy' });
      context.tracker.handleBlock(createTestScan([createTestCreation({ code: CODE })]));
      await drain();
      context.bot.sendMessage.mock.resetCalls();
      context.tracker.handleBlock(
        createTestScan([
          createTestCreation({
            address: CONTRACT_B,
            txFrom: OTHER_DEPLOYER,
            creator: OTHER_DEPLOYER,
            code: CODE_V2,
          }),
        ]),
      );
      await drain();
      return context;
    };

    it('links the alert of a similar contract to its web pages and to the diff with its match', async () => {
      const { bot } = await startWithSimilarAlert();

      const [{ text }] = sentMessages(bot);

      assert.ok(text.includes(`href="http://203.0.113.5:9999/contract/${CONTRACT_B}"`));
      assert.ok(text.includes(`href="http://203.0.113.5:9999/diff/${CONTRACT_B}/${CONTRACT_A}"`));
    });

    it('sends the card of a contract of a watched deployer to each chat without buttons', async () => {
      const { bot, tracker, watchlist } = await startAdapter();
      watchlist.add({ address: DEPLOYER, label: 'enemy' });

      tracker.handleBlock(createTestScan([createTestCreation({ code: CODE })]));
      await drain();

      const messages = sentMessages(bot);
      assert.deepEqual(messages.map((it) => it.chatId).sort(), [CHAT_ID, PRIVATE_CHAT_ID]);
      assert.match(messages[0].text, /🚨 <b>enemy<\/b> deployed a contract/);
      assert.match(messages[0].text, new RegExp(CONTRACT_A));
      assert.equal(messages[0].options.parse_mode, 'HTML');
      assert.equal(messages[0].options.reply_markup, undefined);
    });

    it('sends the card of a similar contract with the remove and watch buttons', async () => {
      const { bot, tracker } = await startWithSimilarAlert();

      const [message] = sentMessages(bot);
      assert.match(message.text, /🧬 <b>Similar contract by an unknown deployer<\/b>/);
      assert.deepEqual(message.callbacks, [`rr:${CONTRACT_B}:a`, `cw:${CONTRACT_B}:a`]);
      assert.equal(tracker.referenceCodeCount, 2);
    });

    it('watches the deployer on the button of the alert and keeps the alert a card', async () => {
      const { bot, watchlist } = await startWithSimilarAlert();

      await press(bot, `cw:${CONTRACT_B}:a`, FOREIGN_MESSAGE_ID);

      assert.equal(watchlist.get(OTHER_DEPLOYER)?.addedBy, `tg:${USER_ID}`);
      assert.deepEqual(toasts(bot), ['The deployer is on the watchlist']);
      const [edit] = edits(bot);
      assert.equal(edit.messageId, FOREIGN_MESSAGE_ID);
      assert.match(edit.text, new RegExp(CONTRACT_B));
      assert.deepEqual(edit.callbacks, []);
    });

    it('removes a wrong similar contract on the button of the alert and offers to add it back', async () => {
      const { bot, contractStore, tracker } = await startWithSimilarAlert({
        [CONTRACT_B]: CODE_V2,
      });

      await press(bot, `rr:${CONTRACT_B}:a`, FOREIGN_MESSAGE_ID);

      assert.equal(contractStore.get(CONTRACT_B), undefined);
      assert.equal(tracker.referenceCodeCount, 1);
      assert.deepEqual(toasts(bot), ['Contract removed']);
      assert.deepEqual(edits(bot)[0].callbacks, [`ra:${CONTRACT_B}:a`]);

      await press(bot, `ra:${CONTRACT_B}:a`, FOREIGN_MESSAGE_ID);

      assert.equal(contractStore.get(CONTRACT_B)?.reason, 'manual');
      assert.equal(tracker.referenceCodeCount, 2);
      assert.equal(toasts(bot)[1], 'Added: new bytecode is compared with it');
    });

    it('does not make an alert a menu: the finish button of a menu does not delete it', async () => {
      const { bot } = await startWithSimilarAlert();
      await press(bot, `cw:${CONTRACT_B}:a`, FOREIGN_MESSAGE_ID);
      const menuMessageId = await openMenu(bot);

      await press(bot, 'fin', menuMessageId);

      assert.deepEqual(deletedIds(bot), [menuMessageId]);
    });

    it('reports a failing and a recovered block scan', async () => {
      const { bot, follower } = await startAdapter();

      follower.emit('ScanFailing', { failures: 8, error: 'timeout <5s>' });
      follower.emit('ScanRecovered');
      follower.emit('BlocksSkipped', { from: 10, to: 20 });
      await drain();

      const texts = sentMessages(bot)
        .filter((it) => it.chatId === CHAT_ID)
        .map((it) => it.text);
      assert.match(texts[0], /Block scan fails<\/b>: 8 times in a row\n<code>timeout &lt;5s&gt;/);
      assert.match(texts[1], /Block scan works again/);
      assert.match(texts[2], /Blocks 10–20 were not scanned/);
    });
  });

  describe('access', () => {
    it('tells a chat outside of the list its chat ID on /catracker, one time', async () => {
      const { bot } = await startAdapter();

      await receive(bot, '/catracker', { chatId: STRANGER_CHAT_ID });
      await receive(bot, '/catracker', { chatId: STRANGER_CHAT_ID });

      const messages = sentMessages(bot);
      assert.equal(messages.length, 1);
      assert.equal(messages[0].chatId, STRANGER_CHAT_ID);
      assert.match(messages[0].text, /Chat ID: <code>555<\/code>/);
      assert.deepEqual(messages[0].callbacks, []);
    });

    it('does not answer another text of a chat outside of the list', async () => {
      const { bot } = await startAdapter();

      await receive(bot, 'hello', { chatId: STRANGER_CHAT_ID });
      await receive(bot, '/status', { chatId: STRANGER_CHAT_ID });

      assert.deepEqual(sentMessages(bot), []);
    });

    it('rejects a button of a chat outside of the list', async () => {
      const { bot, watchlist } = await startAdapter();
      watchlist.add({ address: DEPLOYER });

      await press(bot, `wr:${DEPLOYER}`, FOREIGN_MESSAGE_ID, { chatId: STRANGER_CHAT_ID });

      assert.equal(watchlist.size, 1);
      assert.deepEqual(toasts(bot), ['Unauthorized']);
      assert.deepEqual(edits(bot), []);
    });

    it('ignores a /catracker that is older than the start', async () => {
      const { bot } = await startAdapter();

      await receive(bot, '/catracker', { date: NOW / 1000 - 60 });

      assert.deepEqual(sentMessages(bot), []);
    });
  });

  describe('session', () => {
    it('opens the menu in one message on /catracker and deletes the command', async () => {
      const { bot } = await startAdapter();

      await receive(bot, '/catracker', { messageId: COMMAND_MESSAGE_ID });

      const messages = sentMessages(bot);
      assert.equal(messages.length, 1);
      assert.equal(messages[0].chatId, CHAT_ID);
      assert.match(messages[0].text, /Contract creation tracker/);
      assert.ok(messages[0].callbacks.includes('fin'));
      assert.deepEqual(deletedIds(bot), [COMMAND_MESSAGE_ID]);
    });

    it('opens the menu on the command with the bot name', async () => {
      const { bot } = await startAdapter();

      await receive(bot, '/catracker@tracker_bot');

      assert.equal(sentMessages(bot).length, 1);
    });

    it('does not read other commands: they are for other bots of the chat', async () => {
      const { bot, watchlist } = await startAdapter();

      await receive(bot, '/menu');
      await receive(bot, '/start');
      await receive(bot, '/status');
      await receive(bot, `/watch ${DEPLOYER}`);
      await receive(bot, '/catrackers');

      assert.deepEqual(sentMessages(bot), []);
      assert.deepEqual(deletedIds(bot), []);
      assert.equal(watchlist.size, 0);
    });

    it('does not read a text without an open question, in a session too', async () => {
      const { bot, watchlist } = await startAdapter();
      await openMenu(bot);

      await receive(bot, DEPLOYER);
      await receive(bot, '/status');

      assert.equal(watchlist.size, 0);
      assert.deepEqual(edits(bot), []);
      assert.deepEqual(deletedIds(bot), []);
      assert.deepEqual(sentMessages(bot), []);
    });

    it('changes the menu message on a button and sends no new message', async () => {
      const { bot } = await startAdapter();
      const menuMessageId = await openMenu(bot);

      await press(bot, 'st', menuMessageId);
      await press(bot, 'm', menuMessageId);

      const [settingsEdit, menuEdit] = edits(bot);
      assert.equal(settingsEdit.messageId, menuMessageId);
      assert.match(settingsEdit.text, /⚙️ <b>Settings<\/b>/);
      assert.match(menuEdit.text, /Contract creation tracker/);
      assert.deepEqual(sentMessages(bot), []);
      assert.equal(bot.answerCallbackQuery.mock.callCount(), 2);
    });

    it('deletes the menu message on the finish button', async () => {
      const { bot } = await startAdapter();
      const menuMessageId = await openMenu(bot);

      await press(bot, 'fin', menuMessageId);

      assert.deepEqual(deletedIds(bot), [menuMessageId]);
      assert.deepEqual(toasts(bot), ['Finished']);
      assert.deepEqual(sentMessages(bot), []);
      assert.deepEqual(edits(bot), []);
    });

    it('deletes on finish the messages of the user that it could not delete at once', async () => {
      const { bot } = await startAdapter();
      bot.deleteMessage.mock.mockImplementationOnce(async () => {
        throw new Error('ETELEGRAM: 400 Bad Request: message cannot be deleted');
      });
      await receive(bot, '/catracker', { messageId: COMMAND_MESSAGE_ID });
      const menuMessageId = await sentMessageId(bot, 0);
      bot.deleteMessage.mock.resetCalls();

      await press(bot, 'fin', menuMessageId);

      assert.deepEqual(deletedIds(bot).sort(), [COMMAND_MESSAGE_ID, menuMessageId].sort());
    });

    it('finishes the earlier menu of the user when the user opens a new one', async () => {
      const { bot } = await startAdapter();
      const firstMenuId = await openMenu(bot);

      await receive(bot, '/catracker', { messageId: COMMAND_MESSAGE_ID + 1 });

      assert.deepEqual(deletedIds(bot).sort(), [firstMenuId, COMMAND_MESSAGE_ID + 1].sort());
      assert.equal(sentMessages(bot).length, 1);
    });

    it('keeps the menus of two users of one chat apart', async () => {
      const { bot } = await startAdapter();
      const firstMenuId = await openMenu(bot);
      const secondMenuId = await openMenu(bot, { userId: OTHER_USER_ID });

      await press(bot, 'fin', secondMenuId, { userId: OTHER_USER_ID });

      assert.notEqual(firstMenuId, secondMenuId);
      assert.deepEqual(deletedIds(bot), [secondMenuId]);
    });

    it('sends a new menu message if Telegram cannot change the old one', async () => {
      const { bot } = await startAdapter();
      const menuMessageId = await openMenu(bot);
      bot.editMessageText.mock.mockImplementationOnce(async () => {
        throw new Error('ETELEGRAM: 400 Bad Request: message to edit not found');
      });

      await press(bot, 'st', menuMessageId);
      const [replacement] = sentMessages(bot);
      const newMenuId = await sentMessageId(bot, 0);
      await press(bot, 'fin', newMenuId);

      assert.match(replacement.text, /⚙️ <b>Settings<\/b>/);
      assert.deepEqual(deletedIds(bot), [newMenuId]);
    });

    it('serves a menu message of an earlier run and deletes it on finish', async () => {
      const { bot } = await startAdapter();

      await press(bot, 'ss', FOREIGN_MESSAGE_ID);
      await press(bot, 'fin', FOREIGN_MESSAGE_ID);

      assert.equal(edits(bot)[0].messageId, FOREIGN_MESSAGE_ID);
      assert.match(edits(bot)[0].text, /Blocks: scanned 100 · lag 5/);
      assert.deepEqual(deletedIds(bot), [FOREIGN_MESSAGE_ID]);
    });

    it('answers an unknown button without a change of the message', async () => {
      const { bot } = await startAdapter();
      const menuMessageId = await openMenu(bot);

      await press(bot, 'zz:1', menuMessageId);

      assert.deepEqual(toasts(bot), ['Unknown button']);
      assert.deepEqual(edits(bot), []);
    });

    it('does not fail if Telegram says that the message is not modified', async () => {
      const { bot, logger } = await startAdapter();
      const menuMessageId = await openMenu(bot);
      bot.editMessageText.mock.mockImplementation(async () => {
        throw new Error('ETELEGRAM: 400 Bad Request: message is not modified');
      });

      await press(bot, 'ss', menuMessageId);

      assert.deepEqual(toasts(bot), ['Updated']);
      assert.deepEqual(sentMessages(bot), []);
      assert.equal(logger.has('Callback query failed'), false);
    });

    it('reports a button that fails and keeps working', async () => {
      const { bot, tracker, logger } = await startAdapter();
      const menuMessageId = await openMenu(bot);
      mock.method(tracker, 'inspect', async () => {
        throw new Error('node is down');
      });

      await press(bot, `c:${CONTRACT_A}`, menuMessageId);
      await press(bot, 'm', menuMessageId);

      assert.equal(toasts(bot)[0], 'Failed. See the log.');
      assert.equal(logger.has('Callback query failed'), true);
      assert.match(edits(bot)[0].text, /Contract creation tracker/);
    });
  });

  describe('questions', () => {
    it('asks in the menu message, with a cancel button and the hint for a group', async () => {
      const { bot } = await startAdapter();
      const menuMessageId = await openMenu(bot);

      await press(bot, 'wa', menuMessageId);

      const [edit] = edits(bot);
      assert.equal(edit.messageId, menuMessageId);
      assert.match(edit.text, /Add to the watchlist/);
      assert.match(edit.text, /In a group: send it as a reply to this message/);
      assert.deepEqual(edit.callbacks, ['wl:0']);
      assert.deepEqual(sentMessages(bot), []);
    });

    it('has no hint for a group in a private chat', async () => {
      const { bot } = await startAdapter();
      const menuMessageId = await openMenu(bot, { chatId: PRIVATE_CHAT_ID });

      await press(bot, 'wa', menuMessageId, { chatId: PRIVATE_CHAT_ID });

      assert.doesNotMatch(edits(bot)[0].text, /In a group/);
    });

    it('takes the next text as the answer, deletes it and shows the result in the menu message', async () => {
      const { bot, watchlist } = await startAdapter();
      const menuMessageId = await openMenu(bot);
      await press(bot, 'wa', menuMessageId);

      const answerId = await receive(bot, `${DEPLOYER} main enemy`);

      assert.equal(watchlist.get(DEPLOYER)?.label, 'main enemy');
      assert.equal(watchlist.get(DEPLOYER)?.addedBy, `tg:${USER_ID}`);
      assert.deepEqual(deletedIds(bot), [answerId]);
      const result = edits(bot)[1];
      assert.equal(result.messageId, menuMessageId);
      assert.match(result.text, /👁 <b>main enemy<\/b>/);
      assert.ok(result.callbacks.includes(`wn:${DEPLOYER}`));
      assert.deepEqual(sentMessages(bot), []);
    });

    it('shows a wrong answer with its text and offers to try again', async () => {
      const { bot, watchlist } = await startAdapter();
      const menuMessageId = await openMenu(bot);
      await press(bot, 'wa', menuMessageId);

      await receive(bot, '0x123 <b>');

      assert.equal(watchlist.size, 0);
      const result = edits(bot)[1];
      assert.match(result.text, /❌ invalid address\n\nYour answer: <code>0x123 &lt;b&gt;<\/code>/);
      assert.deepEqual(result.callbacks, ['wa', 'm']);
    });

    it('takes only one text as the answer', async () => {
      const { bot, watchlist } = await startAdapter();
      const menuMessageId = await openMenu(bot);
      await press(bot, 'wa', menuMessageId);
      const answerId = await receive(bot, '0x123');

      await receive(bot, `${DEPLOYER} late`);

      assert.equal(watchlist.size, 0);
      assert.deepEqual(deletedIds(bot), [answerId]);
    });

    it('takes the answer only from the user who pressed the button', async () => {
      const { bot, watchlist } = await startAdapter();
      const menuMessageId = await openMenu(bot);
      await press(bot, 'wa', menuMessageId);

      await receive(bot, `${DEPLOYER} not mine`, { userId: OTHER_USER_ID });

      assert.equal(watchlist.size, 0);
      assert.deepEqual(deletedIds(bot), []);
    });

    it('takes the answer only in the chat of the question', async () => {
      const { bot, watchlist } = await startAdapter();
      const menuMessageId = await openMenu(bot);
      await press(bot, 'wa', menuMessageId);

      await receive(bot, DEPLOYER, { chatId: PRIVATE_CHAT_ID });

      assert.equal(watchlist.size, 0);
    });

    it('cancels the question on a press of any button', async () => {
      const { bot, watchlist } = await startAdapter();
      const menuMessageId = await openMenu(bot);
      await press(bot, 'wa', menuMessageId);

      await press(bot, 'wl:0', menuMessageId);
      await receive(bot, DEPLOYER);

      assert.equal(watchlist.size, 0);
      assert.deepEqual(deletedIds(bot), []);
    });

    it('does not wait for the answer longer than the question time', async () => {
      const { bot, watchlist } = await startAdapter();
      const menuMessageId = await openMenu(bot);
      await press(bot, 'wa', menuMessageId);

      mock.timers.tick(QUESTION_TTL_MS + 1000);
      await receive(bot, DEPLOYER);

      assert.equal(watchlist.size, 0);
      assert.deepEqual(deletedIds(bot), []);
    });

    it('shows a failure of the answer in the menu message and keeps working', async () => {
      const { bot, tracker, logger } = await startAdapter();
      const menuMessageId = await openMenu(bot);
      mock.method(tracker, 'inspect', async () => {
        throw new Error('node is down');
      });
      await press(bot, 'ci', menuMessageId);

      await receive(bot, CONTRACT_A);
      await press(bot, 'm', menuMessageId);

      assert.match(edits(bot)[1].text, /❌ Failed: <code>Error: node is down<\/code>/);
      assert.equal(logger.has('Answer handling failed'), true);
      assert.match(edits(bot)[2].text, /Contract creation tracker/);
    });
  });

  describe('watchlist', () => {
    it('lists the watched addresses with a button for each one', async () => {
      const { bot, watchlist } = await startAdapter();
      const menuMessageId = await openMenu(bot);
      watchlist.add({ address: DEPLOYER, label: 'enemy' });

      await press(bot, 'wl:0', menuMessageId);

      const [edit] = edits(bot);
      assert.match(edit.text, /<b>Watchlist \(1\)<\/b>/);
      assert.deepEqual(edit.callbacks, [`w:${DEPLOYER}`, 'wa', 'm']);
    });

    it('opens the entry of an address with its contract count', async () => {
      const { bot, tracker, watchlist } = await startAdapter();
      const menuMessageId = await openMenu(bot);
      watchlist.add({ address: DEPLOYER, label: 'enemy' });
      tracker.handleBlock(createTestScan([createTestCreation({ code: CODE })]));

      await press(bot, `w:${DEPLOYER}`, menuMessageId);

      const [edit] = edits(bot);
      assert.match(edit.text, /Contracts: 1, last/);
      assert.ok(edit.callbacks.includes(`wc:${DEPLOYER}:0`));
    });

    it('changes the label with the answer to the label question', async () => {
      const { bot, watchlist } = await startAdapter();
      const menuMessageId = await openMenu(bot);
      watchlist.add({ address: DEPLOYER, label: 'old' });

      await press(bot, `wn:${DEPLOYER}`, menuMessageId);
      await receive(bot, 'new name');

      assert.deepEqual(edits(bot)[0].callbacks, [`w:${DEPLOYER}`]);
      assert.equal(watchlist.get(DEPLOYER)?.label, 'new name');
      assert.match(edits(bot)[1].text, /👁 <b>new name<\/b>/);
    });

    it('asks before the removal and removes after the confirmation', async () => {
      const { bot, watchlist } = await startAdapter();
      const menuMessageId = await openMenu(bot);
      watchlist.add({ address: DEPLOYER, label: 'enemy' });

      await press(bot, `wq:${DEPLOYER}`, menuMessageId);
      assert.equal(watchlist.size, 1);
      assert.deepEqual(edits(bot)[0].callbacks, [`wr:${DEPLOYER}`, `w:${DEPLOYER}`]);

      await press(bot, `wr:${DEPLOYER}`, menuMessageId);
      assert.equal(watchlist.size, 0);
      assert.equal(toasts(bot)[1], 'Removed from the watchlist');
      assert.match(edits(bot)[1].text, /The watchlist is empty/);
    });

    it('keeps the contracts of a removed address, or removes them by request', async () => {
      const { bot, tracker, watchlist, contractStore } = await startAdapter();
      const menuMessageId = await openMenu(bot);
      watchlist.add({ address: DEPLOYER, label: 'enemy' });
      tracker.handleBlock(createTestScan([createTestCreation({ code: CODE })]));
      await drain();

      await press(bot, `wq:${DEPLOYER}`, menuMessageId);
      assert.deepEqual(edits(bot)[0].callbacks, [
        `wr:${DEPLOYER}`,
        `wx:${DEPLOYER}`,
        `w:${DEPLOYER}`,
      ]);

      await press(bot, `wr:${DEPLOYER}`, menuMessageId);
      assert.equal(contractStore.get(CONTRACT_A)?.reason, 'watched');
      assert.equal(tracker.referenceCodeCount, 1);

      watchlist.add({ address: DEPLOYER });
      await press(bot, `wx:${DEPLOYER}`, menuMessageId);
      assert.equal(watchlist.size, 0);
      assert.equal(contractStore.get(CONTRACT_A), undefined);
      assert.equal(tracker.referenceCodeCount, 0);
      assert.equal(toasts(bot).at(-1), 'Removed with 1 contracts');
    });

    it('shows the watchlist for an entry that is not there any more', async () => {
      const { bot } = await startAdapter();
      const menuMessageId = await openMenu(bot);

      await press(bot, `w:${DEPLOYER}`, menuMessageId);

      assert.deepEqual(toasts(bot), ['The address is not on the watchlist']);
      assert.match(edits(bot)[0].text, /The watchlist is empty/);
    });

    it('lists the contracts of a watched address', async () => {
      const { bot, tracker, watchlist } = await startAdapter();
      const menuMessageId = await openMenu(bot);
      watchlist.add({ address: DEPLOYER, label: 'enemy' });
      tracker.handleBlock(createTestScan([createTestCreation({ code: CODE })]));

      await press(bot, `wc:${DEPLOYER}:0`, menuMessageId);

      const [edit] = edits(bot);
      assert.match(edit.text, /Contracts of enemy/);
      assert.deepEqual(edit.callbacks, [`c:${CONTRACT_A}`, `w:${DEPLOYER}`, 'm']);
    });
  });

  describe('contracts', () => {
    it('lists the latest kept contracts with a button for each one', async () => {
      const { bot, tracker, watchlist } = await startAdapter();
      const menuMessageId = await openMenu(bot);
      watchlist.add({ address: DEPLOYER });
      tracker.handleBlock(createTestScan([createTestCreation({ code: CODE })]));

      await press(bot, 'cl:0', menuMessageId);

      const [edit] = edits(bot);
      assert.match(edit.text, /🗂 <b>Contracts<\/b>\nThe bytecode of each new contract is compared/);
      assert.deepEqual(edit.callbacks, [`c:${CONTRACT_A}`, 'rp', 'm']);
    });

    it('says that nothing is recorded in an empty database', async () => {
      const { bot } = await startAdapter();
      const menuMessageId = await openMenu(bot);

      await press(bot, 'cl:0', menuMessageId);

      assert.match(edits(bot)[0].text, /No contracts yet\. Add one by hand/);
      assert.deepEqual(edits(bot)[0].callbacks, ['rp', 'm']);
    });

    it('opens the card of a contract with the navigation row', async () => {
      const { bot, tracker, watchlist } = await startAdapter();
      const menuMessageId = await openMenu(bot);
      watchlist.add({ address: DEPLOYER, label: 'enemy' });
      tracker.handleBlock(createTestScan([createTestCreation({ code: CODE })]));

      await press(bot, `c:${CONTRACT_A}`, menuMessageId);

      const [edit] = edits(bot);
      assert.match(edit.text, /🚨 <b>enemy<\/b> deployed a contract/);
      assert.deepEqual(edit.callbacks, [`rr:${CONTRACT_A}:n`, `w:${DEPLOYER}`, 'cl:0', 'm']);
    });

    it('says that an address without code is not a contract and leaves the message', async () => {
      const { bot } = await startAdapter();
      const menuMessageId = await openMenu(bot);

      await press(bot, `c:${CONTRACT_A}`, menuMessageId);

      assert.deepEqual(toasts(bot), ['This address has no code: it is not a contract']);
      assert.deepEqual(edits(bot), []);
    });

    it('asks for an address and shows the card of the answer', async () => {
      const { bot } = await startAdapter({ chainCodes: { [CONTRACT_A]: CODE } });
      const menuMessageId = await openMenu(bot);

      await press(bot, 'ci', menuMessageId);
      await receive(bot, CONTRACT_A);

      assert.match(edits(bot)[0].text, /Send the address of the contract/);
      assert.match(edits(bot)[1].text, /📄 <b>Contract<\/b>/);
      assert.match(edits(bot)[1].text, /4,000 bytes/);
    });
  });

  describe('contracts added and removed by hand', () => {
    it('asks for a contract and adds the answer to the database with its label', async () => {
      const { bot, contractStore, tracker } = await startAdapter({
        chainCodes: { [CONTRACT_A]: CODE },
      });
      const menuMessageId = await openMenu(bot);

      await press(bot, 'rp', menuMessageId);
      await receive(bot, `${CONTRACT_A} enemy bot v1`);

      assert.match(edits(bot)[0].text, /Add a contract/);
      assert.deepEqual(edits(bot)[0].callbacks, ['cl:0']);
      assert.equal(contractStore.get(CONTRACT_A)?.label, 'enemy bot v1');
      assert.equal(contractStore.get(CONTRACT_A)?.reason, 'manual');
      assert.equal(tracker.referenceCodeCount, 1);
      const card = edits(bot)[1];
      assert.match(card.text, /🏷 enemy bot v1/);
      assert.deepEqual(card.callbacks, [`rr:${CONTRACT_A}:n`, 'cl:0', 'm']);
    });

    it('offers to try again for an address without code', async () => {
      const { bot } = await startAdapter();
      const menuMessageId = await openMenu(bot);

      await press(bot, 'rp', menuMessageId);
      await receive(bot, CONTRACT_A);

      const result = edits(bot)[1];
      assert.match(result.text, /has no code/);
      assert.deepEqual(result.callbacks, ['rp', 'm']);
    });

    it('lists a contract added by hand with the other contracts', async () => {
      const { bot, tracker } = await startAdapter({ chainCodes: { [CONTRACT_A]: CODE } });
      const menuMessageId = await openMenu(bot);
      await tracker.addContract(CONTRACT_A, 'enemy v1');

      await press(bot, 'cl:0', menuMessageId);

      const [edit] = edits(bot);
      assert.match(edit.text, new RegExp(CONTRACT_A));
      assert.deepEqual(edit.callbacks, [`c:${CONTRACT_A}`, 'rp', 'm']);
    });

    it('adds a checked contract and removes it on the buttons of its card', async () => {
      const { bot, tracker, contractStore } = await startAdapter({
        chainCodes: { [CONTRACT_A]: CODE },
      });
      const menuMessageId = await openMenu(bot);

      await press(bot, `c:${CONTRACT_A}`, menuMessageId);
      assert.deepEqual(edits(bot)[0].callbacks, [`ra:${CONTRACT_A}:n`, 'cl:0', 'm']);

      await press(bot, `ra:${CONTRACT_A}:n`, menuMessageId);
      assert.equal(tracker.referenceCodeCount, 1);
      assert.deepEqual(edits(bot)[1].callbacks, [`rr:${CONTRACT_A}:n`, 'cl:0', 'm']);

      await press(bot, `rr:${CONTRACT_A}:n`, menuMessageId);
      assert.equal(contractStore.get(CONTRACT_A), undefined);
      assert.equal(tracker.referenceCodeCount, 0);
      assert.deepEqual(toasts(bot).slice(1), [
        'Added: new bytecode is compared with it',
        'Contract removed',
      ]);
      assert.ok(edits(bot)[2].callbacks.includes(`ra:${CONTRACT_A}:n`));
    });

    it('goes back to the list after the removal of a contract that has no card', async () => {
      const { bot, tracker, watchlist, contractStore } = await startAdapter();
      const menuMessageId = await openMenu(bot);
      watchlist.add({ address: DEPLOYER });
      tracker.handleBlock(createTestScan([createTestCreation({ code: CODE })]));
      await drain();

      await press(bot, `rr:${CONTRACT_A}:n`, menuMessageId);

      assert.equal(contractStore.get(CONTRACT_A), undefined);
      assert.match(edits(bot)[0].text, /No contracts yet/);
    });

    it('shows the count of the contracts on the menu', async () => {
      const { bot, tracker } = await startAdapter({ chainCodes: { [CONTRACT_A]: CODE } });
      const menuMessageId = await openMenu(bot);
      await tracker.addContract(CONTRACT_A);

      await press(bot, 'm', menuMessageId);

      assert.deepEqual(edits(bot)[0].callbacks.slice(0, 2), ['wl:0', 'cl:0']);
      assert.match(JSON.stringify(bot.editMessageText.mock.calls[0].arguments), /Contracts \(1\)/);
    });
  });

  describe('settings', () => {
    it('changes the mode on its button', async () => {
      const { bot, settings } = await startAdapter({ traceEnabled: false });
      const menuMessageId = await openMenu(bot);

      await press(bot, 'sm:all', menuMessageId);

      assert.equal(settings.mode, 'all');
      assert.deepEqual(toasts(bot), ['Mode: all']);
      assert.match(edits(bot)[0].text, /The node has no trace API/);
    });

    it('changes the threshold on its button', async () => {
      const { bot, settings } = await startAdapter();
      const menuMessageId = await openMenu(bot);

      await press(bot, 'sh:90', menuMessageId);

      assert.equal(settings.threshold, 90);
      assert.match(edits(bot)[0].text, /from 90% match/);
    });

    it('asks for another threshold and sets the answer', async () => {
      const { bot, settings } = await startAdapter();
      const menuMessageId = await openMenu(bot);

      await press(bot, 'shp', menuMessageId);
      await receive(bot, '85%');

      assert.deepEqual(edits(bot)[0].callbacks, ['st']);
      assert.equal(settings.threshold, 85);
      assert.match(edits(bot)[1].text, /from 85% match/);
    });

    it('offers to try again for a threshold out of range', async () => {
      const { bot, settings } = await startAdapter();
      const menuMessageId = await openMenu(bot);

      await press(bot, 'shp', menuMessageId);
      await receive(bot, '250');

      assert.equal(settings.threshold, 80);
      assert.deepEqual(edits(bot)[1].callbacks, ['shp', 'm']);
    });
  });

  describe('status and rescan', () => {
    /** Makes the rescan of the follower end only when the test says so. */
    const holdRescan = (/** @type {ReturnType<typeof createMockFollower>} */ follower) => {
      const { promise, resolve } = Promise.withResolvers();
      follower.rescan.mock.mockImplementation(() => promise);
      return async () => {
        resolve({ ok: true, blocks: 1000, failedBlocks: 0, partialBlocks: 0, detected: 4 });
        await drain();
      };
    };

    it('shows the status with a refresh button', async () => {
      const { bot } = await startAdapter();
      const menuMessageId = await openMenu(bot);

      await press(bot, 'ss', menuMessageId);

      const [edit] = edits(bot);
      assert.match(edit.text, /Blocks: scanned 100 · lag 5/);
      assert.deepEqual(edit.callbacks, ['ss', 'm']);
    });

    it('offers the block counts of a rescan', async () => {
      const { bot } = await startAdapter();
      const menuMessageId = await openMenu(bot);

      await press(bot, 'rs', menuMessageId);

      assert.deepEqual(edits(bot)[0].callbacks, [
        'rn:1000',
        'rn:5000',
        'rn:20000',
        'rnp',
        'st',
        'm',
      ]);
    });

    it('shows the progress and then the result of a rescan in the menu message', async () => {
      const { bot, follower } = await startAdapter();
      const menuMessageId = await openMenu(bot);
      const endRescan = holdRescan(follower);

      await press(bot, 'rn:1000', menuMessageId);
      assert.deepEqual(follower.rescan.mock.calls[0].arguments, [1000]);
      assert.match(edits(bot)[0].text, /Rescan of 1,000 blocks is in progress/);

      await endRescan();
      assert.equal(edits(bot)[1].messageId, menuMessageId);
      assert.match(edits(bot)[1].text, /Rescan done<\/b>: 1,000 blocks · 4 new alerts/);
      assert.deepEqual(sentMessages(bot), []);
    });

    it('shows the result above the next screen if the user left the rescan screen', async () => {
      const { bot, follower } = await startAdapter();
      const menuMessageId = await openMenu(bot);
      const endRescan = holdRescan(follower);
      await press(bot, 'rn:1000', menuMessageId);
      await press(bot, 'st', menuMessageId);

      await endRescan();
      assert.equal(edits(bot).length, 2);

      await press(bot, 'm', menuMessageId);
      await press(bot, 'st', menuMessageId);
      assert.match(edits(bot)[2].text, /^✅ <b>Rescan done<\/b>.*\n\n🤖 <b>Contract creation/);
      assert.doesNotMatch(edits(bot)[3].text, /Rescan done/);
    });

    it('shows no result of a rescan after the finish of the session', async () => {
      const { bot, follower } = await startAdapter();
      const menuMessageId = await openMenu(bot);
      const endRescan = holdRescan(follower);
      await press(bot, 'rn:1000', menuMessageId);
      await press(bot, 'fin', menuMessageId);

      await endRescan();

      assert.equal(edits(bot).length, 1);
      assert.deepEqual(sentMessages(bot), []);
    });

    it('notes the blocks that the node could not trace in the result', async () => {
      const { bot } = await startAdapter();
      const menuMessageId = await openMenu(bot);

      await press(bot, 'rn:1000', menuMessageId);

      assert.match(edits(bot).at(-1)?.text ?? '', /3 blocks are too old for a trace/);
    });

    it('asks for another block count and starts the rescan of the answer', async () => {
      const { bot, follower } = await startAdapter();
      const menuMessageId = await openMenu(bot);

      await press(bot, 'rnp', menuMessageId);
      await receive(bot, '2 500');

      assert.deepEqual(follower.rescan.mock.calls[0].arguments, [2500]);
      assert.match(edits(bot).at(-1)?.text ?? '', /Rescan done<\/b>: 2,500 blocks/);
    });

    it('shows the reason if the rescan does not start', async () => {
      const { bot, follower } = await startAdapter();
      const menuMessageId = await openMenu(bot);
      follower.rescan.mock.mockImplementation(async () => ({
        ok: false,
        reason: 'the watchlist is empty',
      }));

      await press(bot, 'rn:1000', menuMessageId);

      assert.match(edits(bot)[0].text, /❌ the watchlist is empty/);
      assert.equal(edits(bot).length, 1);
    });
  });

  describe('stop', () => {
    it('stops the polling and sends no more alerts', async () => {
      const { adapter, bot, tracker, watchlist } = await startAdapter();
      watchlist.add({ address: DEPLOYER });

      await adapter.stop();
      tracker.handleBlock(createTestScan([createTestCreation({ code: CODE })]));
      await drain();

      assert.equal(bot.stopPolling.mock.callCount(), 1);
      assert.deepEqual(sentMessages(bot), []);
    });
  });
});
