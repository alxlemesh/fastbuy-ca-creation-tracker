# Architecture

The structure follows fastbuy-node: three layers, a composition root and a shared kernel.

| Layer                | Folders / files                             | Role                                         |
| -------------------- | ------------------------------------------- | -------------------------------------------- |
| **domain**           | `src/app/domain/`                           | types and the bytecode fingerprint           |
| **application**      | `src/app/` except `src/app/domain/`         | orchestration; defines the ports             |
| **infrastructure**   | `src/infra/{blockchain,db,logger,telegram}/` | adapters of the ports                        |
| **composition root** | `src/*.js`, `src/config/`                   | builds the object graph, process lifecycle   |
| **shared kernel**    | `src/utils/`                                | technical utilities without state            |

## Dependency rules

- **domain** depends only on itself and on the shared kernel. It does not import viem: the
  code hash comes through the port `HashCode`.
- **application** depends on the domain and on its own ports in `src/app/types/core.ts`. It
  does not know the infrastructure.
- **infrastructure** implements the ports and uses the external SDKs: viem, better-sqlite3,
  node-telegram-bot-api. The Telegram adapter is a driving adapter: it calls the application.
- **composition root** (`src/main.js`) is the only place that knows all the layers.

## Flow of one block

```
BlockFollower ──scanBlock(n, scope)──► creation-scan (node)
      │
      └─handleBlock(creations)──► CreationTracker ──► ContractStore (SQLite)
                                        │
                                        └─ContractDetected──► TelegramAdapter
```

- `BlockFollower` reads the head, scans each block one time in the order of the numbers and
  keeps the cursor in the database. A node failure is expected: the same block is scanned
  again. An error of the handler is a defect: the process stops.
- The scan returns the creations with their code, so `CreationTracker.handleBlock` is
  synchronous. Blocks cannot interleave, and "previous" has one meaning.
- `CreationTracker` holds the fingerprints of the kept contracts in memory and builds them
  again from the database after a contract is added or removed by hand.

## Decisions

- **Events for facts, calls for commands.** The tracker emits `ContractDetected`; the Telegram
  adapter calls the tracker, the watchlist and the settings directly.
- **A kept contract is a contract that new code is compared with.** A contract is kept if it
  has a reason: a watched address created it, its code matched a kept contract at the alert
  level, or the operator added it. There is no separate set of references. A similar contract
  joins the kept ones, so the set follows the versions of a codebase; the operator removes a
  wrong match from its alert. The contracts of an address stay kept after the address leaves
  the watchlist, unless the operator removes them with it.
- **Code is stored only for the kept contracts.** In the mode `all` a creation without an
  alert is one row with hashes. The opcode hash is indexed, so the count of clones needs no
  stored code.
- **A partial scan does not stall the follower.** If the node cannot trace a block, the scan
  returns the direct creations with `isPartial`. The follower counts these blocks and
  `/status` shows the count.
- **Settings of the operator live in the database.** `src/config/config.ts` holds the
  defaults of the first start and the technical limits; the settings screen writes the mode
  and the alert level to the table `settings`.

- **The Telegram UI is one message that changes.** `screens.js` builds a screen — a text with
  inline buttons — from plain data; `telegram-adapter.js` routes a button press to an action
  and changes the menu message to the next screen. The callback data of a button is
  `action:argument:flag` and fits 64 bytes.
- **A session lasts from `/catracker` to the finish button.** It holds the ID of the menu
  message, the open question and the messages to delete. A question is a state of the session,
  not a message: the next text of the user who pressed the button is the answer, and only that
  text is read. This lets the bot share a chat with other bots. Sessions live in memory; a
  menu message of an earlier run gets a new session on its first button press.
- **An alert is not a menu.** The buttons of an alert change the alert itself and belong to no
  session, so the finish button never deletes an alert.

## Tests

`test/unit/` repeats the paths of `src/`. Tests use `node:test`, real SQLite in memory and
mocks of the node and of the bot. No test calls a real node or Telegram.
