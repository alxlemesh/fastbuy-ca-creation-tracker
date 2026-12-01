# Architecture

The structure follows fastbuy-node: three layers, a composition root and a shared kernel.

| Layer                | Folders / files                             | Role                                         |
| -------------------- | ------------------------------------------- | -------------------------------------------- |
| **domain**           | `src/app/domain/`                           | types and the bytecode fingerprint           |
| **application**      | `src/app/` except `src/app/domain/`         | orchestration; defines the ports             |
| **infrastructure**   | `src/infra/{analysis,blockchain,db,logger,telegram,web}/` | adapters of the ports           |
| **composition root** | `src/*.js`, `src/config/`                   | builds the object graph, process lifecycle   |
| **shared kernel**    | `src/utils/`                                | technical utilities without state            |

## Dependency rules

- **domain** depends only on itself and on the shared kernel. It does not import viem: the
  code hash comes through the port `HashCode`.
- **application** depends on the domain and on its own ports in `src/app/types/core.ts`. It
  does not know the infrastructure.
- **infrastructure** implements the ports and uses the external SDKs: viem, better-sqlite3,
  node-telegram-bot-api, sevm, diff. The Telegram adapter and the web adapter are driving
  adapters: they call the application.
- **composition root** (`src/main.js`) is the only place that knows all the layers.

## Flow of one block

```
BlockFollower ──scanBlock(n, scope)──► creation-scan (node)
      │
      └─handleBlock(creations)──► CreationTracker ──► ContractStore (SQLite)
                                        │
                                        ├─ContractDetected──► TelegramAdapter
                                        └─ContractDetected──► CreationRecorder ──► CreationStore
```

- `BlockFollower` reads the head, scans each block one time in the order of the numbers and
  keeps the cursor in the database. A node failure is expected: the same block is scanned
  again. An error of the handler is a defect: the process stops.
- The scan returns the creations with their code, so `CreationTracker.handleBlock` is
  synchronous. Blocks cannot interleave, and "previous" has one meaning.
- `CreationTracker` holds the fingerprints of the kept contracts in memory and builds them
  again from the database after a contract is added or removed by hand.

## Flow of one page

```
browser ──GET /contract/0x…──► WebAdapter ──► ContractExplorer ──► ContractStore, CreationStore
                                                    │
                                                    ├─► Decompiler, DiffLines ──► analysis worker
                                                    └─► DumpStorage, ReadStorage (node)
```

- `CreationRecorder` saves the init code of a detected contract at once and then asks the node
  for the input of the transaction and for the storage slots that it wrote. The record is
  made at the alert, not at the first open of a page: a node without an archive can trace
  only the latest blocks.
- `ContractExplorer` builds the data of a page from the stores. It decompiles a code on the
  first view and caches the result by code hash, an error too. Only the storage page asks the
  node: it reads the full storage and labels each slot with `storage-layout.js`.
- `WebAdapter` routes a request to the explorer and `pages.js` renders the data as HTML. The
  pages have no scripts.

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

- **The decompiler and the diff run in a worker thread.** Both work on code that anyone can
  deploy, and their time on it has no limit. `AnalysisRunner` runs one task at a time and
  stops a task with its worker after a timeout, so a page cannot stop the block scan. A
  failed analysis is an expected result: the page shows the opcodes or the reason.
- **The opcode diff compares opcode names.** The PUSH data is not compared: a new jump target
  or constant would show the lines around it as other code. A line with the same opcode and
  other data is a `changed` line.
- **A web page is not a reason to stop the tracker.** An error of a request handler gives the
  answer 500 and a log record. This is the one place where an unexpected error does not stop
  the process.
- **The pages show only what the stores have.** A contract without a reason has no stored
  code and no page content. The web adapter never asks the node for code.
- **The node is asked for storage only on a click.** The contract page shows the storage that
  was recorded at the creation. The full storage is a separate page behind a button, because
  the dump of a large contract is a heavy request for the node.
- **A slot is labelled by trial, not by a layout.** The node gives a slot by the hash of its
  number, and a bytecode has no storage layout. The explorer hashes the small slot numbers
  and the mapping slots of the addresses it knows for the contract — about 26,000 hashes,
  0.1 s — and matches them with the dump. A slot that no trial gives stays unknown; the page
  says so and does not guess.

## Tests

`test/unit/` repeats the paths of `src/`. Tests use `node:test`, real SQLite in memory and
mocks of the node and of the bot. No test calls a real node or Telegram. The tests of the
analysis runner start the real worker thread, and the tests of the web adapter start a real
HTTP server on a free port of `127.0.0.1`.
