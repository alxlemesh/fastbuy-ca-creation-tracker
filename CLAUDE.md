# CLAUDE.md

## Project

Telegram bot that tracks contract creations on BSC: the creations of watched addresses or all
creations. It writes the contracts to SQLite and reports how much the bytecode of a new contract
matches the earlier ones. It serves web pages with the decompiled code, the diff, the storage
and the creation data of the kept contracts. The structure follows `../fastbuy-node`.

## Commands

```bash
pnpm start       # Run
pnpm check       # Type check + Prettier + ESLint
pnpm test        # Unit tests
pnpm scan 50     # Print the creations of the latest 50 blocks
```

## Stack

- **Package manager:** pnpm
- **Runtime:** Node.js 26+, ESM (`"type": "module"`)
- **Blockchain:** viem (BSC); the scan uses raw JSON-RPC with `debug_trace*` if the node has it
- **DB:** better-sqlite3 (local file `data/tracker.db`)
- **Telegram:** node-telegram-bot-api, long polling
- **Web:** `node:http`, HTML rendered on the server, no scripts on the pages (port 9999)
- **Decompiler and diff:** sevm and diff, in a worker thread (`src/infra/analysis/`)
- **Types:** TypeScript only for the check (`tsc --noEmit`, `checkJs: true`); the code is JS with
  JSDoc, `.ts` files hold types and the config
- **Tests:** Node.js test runner (`node:test` + `node:assert/strict`)

## Documentation

- [README.md](README.md) — setup, commands, modes, how the bytecode match works
- [docs/architecture.md](docs/architecture.md) — layers, the flow of one block, decisions

## Code style

- Prettier: single quotes, trailing commas, 100 characters
- Imports: aliases `#src/*` and `#test/*`; relative paths only for files of the same folder (`./`)
- Private class fields: `#privateField`
- Variables: camelCase; events: PascalCase; files: kebab-case
- Function names start with a verb and name the action exactly
- JSDoc is short: the first sentence answers "what does it do?" and starts with a verb; after it
  only the contract that is not obvious
- Arrow functions instead of function declarations
- The code that knows the contract handles the expected errors; unexpected errors are not
  caught — the process must stop
- `create*` — a direct factory; `make*` — a factory that takes dependencies and returns a function
- Addresses are lower case everywhere (`toAddress`)

## Tests

- The path in `test/unit/` repeats the path in `src/`; the file name is the module name + `.test.js`
- `test/_support/` holds mocks, fixtures and factories
- Test names say what the code does, without "should"
- A new module gets a unit test in the same change
