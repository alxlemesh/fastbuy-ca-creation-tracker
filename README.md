# fastbuy-ca-creation-tracker

Telegram bot that tracks contract creations on BSC. It reports each new contract of the
addresses you watch, writes the contracts to SQLite and shows how much the bytecode of a new
contract matches the earlier ones. In the mode `all` it records each creation on the chain and
also reports a contract of an unknown deployer whose bytecode is similar to a known one.

Each alert has links to the web pages of the contract on port 9999: its decompiled code, the
diff with the contract it matched, its storage and its creation data.

## Quick start

```bash
pnpm install
cp .env.example .env     # set TG_BOT_TOKEN and RPC_URL
pnpm start
```

1. Create a bot with [@BotFather](https://t.me/BotFather) and put its token into `TG_BOT_TOKEN`.
2. Start the tracker and send `/catracker` to the bot. The bot answers with the chat ID.
3. Put the chat ID into `TG_CHAT_IDS` and start the tracker again. For a group: add the bot to
   the group, send `/catracker@your_bot` and use the ID from the answer.
4. Send `/catracker`, open **👁 Watchlist** and press **➕ Add to watchlist**.

The database is the file `data/tracker.db`. The watchlist, the settings and the scan position
are in it, so a restart continues from the last scanned block.

## Using the bot

The bot has one command only: `/catracker`. The bot reads nothing else, so it can share a chat
with other bots. The code of a contract is not in the chat: it is on the
[contract pages](#contract-pages).

`/catracker` opens the menu in **one message**. Each button changes that same message; the bot
sends no new message while you work. **✅ Finish** deletes the menu, so the chat is clean again.

| Button                | What it does                                                          |
| --------------------- | --------------------------------------------------------------------- |
| 👁 Watchlist           | The watched addresses: add one, open one to see its contracts, rename or remove |
| 🗂 Contracts           | The caught contracts: add one by hand, open one to see its matches, remove it |
| 🔍 Check contract      | Asks for an address and shows the card of any contract                 |
| ⚙️ Settings            | Mode, similarity alert level, and **🔄 Rescan blocks** to scan the latest blocks again |
| 📊 Status              | Scan position, node state and counters                                 |
| ✅ Finish              | Deletes the menu message and what is left of your messages             |

**➕ Add to watchlist** is inside **👁 Watchlist**, and **➕ Add contract** is inside
**🗂 Contracts**.

There is one list of contracts, and the bytecode of each new contract is compared with all of
it. A contract gets into the list in three ways:

- a watched address created it;
- you added it by hand with **➕ Add contract** — for a contract that was created before the
  tracker started;
- its bytecode matched a contract of the list at the alert level or more. So a similar contract
  of an unknown deployer joins the list, and the next versions are compared with it too.

**🗑 Remove contract** on a card deletes a contract from the list, for example a wrong match.

When a button needs a value, the menu message shows the question. Send the answer to the chat:
the bot reads it, deletes your message and shows the result in the menu message. A wrong
answer is shown back with a **Try again** button. **✖️ Cancel** or any other button cancels the
question; the bot stops to wait for the answer after 10 minutes.

In a group:

- send the answer as a **reply to the menu message**, unless the privacy mode of the bot is off
  in @BotFather: a bot in a group gets only commands and replies to its messages;
- make the bot an **administrator with the right to delete messages**, or it cannot delete your
  `/catracker` and your answers. Its own menu message it can always delete.

Alerts of new contracts are separate messages and stay in the chat. An alert of a similar
contract has its own buttons: **Remove contract** (it is not the enemy) and **Watch deployer**.
The last line of an alert and of a contract card has the links to the contract pages:
**Code**, **Diff with 0x…** (if the contract has a match) and **Storage and data**.

## What is watched

A creation belongs to a watched address if the address is one of:

- the **sender** of the transaction — a deployer wallet;
- the **creator** — the account that executed `CREATE` / `CREATE2`, for example a factory;
- the **recipient** of the transaction — a contract that deploys through another contract.

## Modes

- `watchlist` (default) — the tracker records and reports only the creations of the watched
  addresses. It reads each block and traces only the transactions of these addresses.
- `all` — the tracker records each creation. It reports the creations of the watched addresses
  and each contract whose bytecode matches a contract of the list at the alert level or more.
  This finds the enemy after a change of the deployer wallet. Creations without an alert are
  not in the list; they are deleted after 14 days (`db.retentionDays` in
  `src/config/config.ts`).

## Bytecode match

Each new contract is compared with the contracts of the list in **🗂 Contracts**:

1. The compiler metadata at the end of the code is removed.
2. The code is read as opcodes; the data of `PUSH` is dropped. Constants, addresses and jump
   targets do not change the result.
3. The match is the share of common 5-opcode windows (Jaccard index).

On real BSC contracts this gives 100% for the same code with other constants, 70–85% for forks
of one codebase and less than 15% for unrelated contracts. A match below 20% is not shown.

The card also shows: identical code or the same code with other constants, the number of copies,
function selectors in common, the size difference, the number of the contract of its sender and
the implementation of an EIP-1167 minimal proxy.

## Contract pages

The tracker serves read-only web pages on port 9999. Only the contracts of the list in
**🗂 Contracts** have pages, because the tracker stores code only for them.

| Address               | What it shows                                                        |
| --------------------- | -------------------------------------------------------------------- |
| `/`                   | The contracts of the list, the newest first                          |
| `/contract/0x…`       | Decompiled code, bytecode and opcodes, creation storage and data     |
| `/contract/0x…/storage` | The storage of the contract now, read from the node                |
| `/diff/0x…`           | The diff of the contract with its best match at creation             |
| `/diff/0xNEW/0xBASE`  | The diff of any two contracts of the list                            |

**Decompiled code.** The [sevm](https://github.com/acuarica/evm) decompiler makes Solidity-like
code from the bytecode. It is not the original source: the names of variables are made up, and
the names of functions come from a signature database. The first open of a page decompiles the
code; the result is kept in the database. If the decompiler cannot read a code, the page shows
its opcodes.

**Diff.** The page compares two contracts in two ways: the decompiled code by lines, and the
opcodes. In the opcode diff a `~` line is the same opcode with other `PUSH` data — a constant,
an address or a jump target — so a changed constant does not show the code around it as new.

**Storage.** When a contract gives an alert, the tracker asks the node for the storage slots
that the creation transaction wrote. The contract page shows these slots with their values at
creation; it does not ask the node. The button **Load current storage** opens
`/contract/0x…/storage`: this page reads the full storage of the contract from the node
(`debug_storageRangeAt`), 1,000 slots in one page, and marks a value that changed after the
creation.

The node gives a slot by the hash of its number, not by the number. So the page finds what a
slot is:

- a state variable — by the hash of the slot numbers 0–63;
- a mapping entry — by trying the addresses that the tracker knows for the contract as the
  key: the parties of its creation and the addresses in its constructor arguments, code and
  storage values. Such a slot shows as `0x1[0xabc…]`: the mapping at slot 1, the key in
  brackets. A mapping of mappings shows two keys;
- an entry whose key is not one of these addresses — the value with "slot not known".

A node that runs with `--cache.preimages` gives the slot numbers itself. A node without
`debug_storageRangeAt` gives no full storage: the page then reads only the slots that were
recorded at the creation.

**Creation data.** The input of the creation transaction, the init code and the constructor
arguments: the bytes of the init code after the runtime code, as 32-byte words.

The pages have **no login**. Set where the server listens and how the links in Telegram look:

| Variable         | Default                 | Meaning                                              |
| ---------------- | ----------------------- | ---------------------------------------------------- |
| `WEB_PORT`       | `9999`                  | Port of the pages                                    |
| `WEB_HOST`       | `0.0.0.0`               | Interface; `127.0.0.1` serves only the same machine  |
| `WEB_PUBLIC_URL` | `http://127.0.0.1:9999` | Base address of the links in the Telegram messages   |

With the defaults the links open only on the machine that runs the tracker. To open them from
a phone, set `WEB_PUBLIC_URL` to the address of the server, for example
`http://203.0.113.5:9999`, and open the port in the firewall. Anyone who knows the address can
then read the pages.

## The node and the trace API

A node reports the contracts that other contracts create only in a trace. The tracker checks on
start if the node has `debug_traceBlockByNumber`:

- **with the trace API** — direct deploys and `CREATE` / `CREATE2` of contracts;
- **without it** — direct deploys only. `/status` shows which case is active.

In the mode `all` the tracker traces each block. In the mode `watchlist` it traces only the
transactions that a watched address sent or received. A node without an archive can trace only
the latest blocks (about 128): `/rescan` and the catch-up after a stop read only the direct
deploys of older blocks and say so.

After a stop the tracker scans the missed blocks, at most 20 000 (`follower.maxCatchUpBlocks`).

## Scripts

| Command                 | Description                                                    |
| ----------------------- | -------------------------------------------------------------- |
| `pnpm start`            | Run the tracker with `.env`                                    |
| `pnpm scan [blocks]`    | Print the creations of the latest blocks, without bot and DB   |
| `pnpm compare 0x… 0x…`  | Print the bytecode match of two contracts                      |
| `pnpm test`             | Unit tests                                                     |
| `pnpm check`            | Type check, Prettier and ESLint                                |
| `pnpm fix`              | Format and auto-fix                                            |

## Requirements

- Node.js >= 26
- pnpm >= 11.11
- A BSC node; the debug API for the creations that contracts make and for the storage of a
  new contract

The code layout is in [docs/architecture.md](docs/architecture.md).
