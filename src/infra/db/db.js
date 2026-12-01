import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';

/**
 * Opens the SQLite database and creates the tables that do not exist.
 *
 * Schema
 * ──────
 * watchlist  – one row per watched address, managed from Telegram
 * contracts  – one row per recorded contract creation. A row with a reason stays forever and
 *              new code is compared with it; ContractStore.prune deletes the other rows by age
 * bytecodes  – code of the kept contracts, one row per code hash
 * creation_data  – init code, transaction input and constructor storage of a contract that gave
 *                  an alert; ContractStore deletes the row with its contract
 * decompilations – cached result of the decompiler, one row per code hash; ContractStore
 *                  deletes the row with the last contract that has the code
 * settings   – string values by key: the tracker settings and the block cursor
 *
 * @param {Object} options
 * @param {string} options.path file path or `:memory:`
 * @param {import('#src/utils/logger.ts').Logger} logger
 * @returns {import('better-sqlite3').Database}
 */
export const initDB = ({ path }, logger) => {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);

  db.pragma('journal_mode = WAL');

  db.exec(`
    CREATE TABLE IF NOT EXISTS watchlist (
      address  TEXT    PRIMARY KEY,
      label    TEXT    NOT NULL DEFAULT '',
      added_by TEXT    NOT NULL DEFAULT '',
      added_at INTEGER NOT NULL DEFAULT (unixepoch())
    )
  `);

  // creator / tx_from / tx_hash are '' and block_number is 0 for a contract added by hand
  db.exec(`
    CREATE TABLE IF NOT EXISTS contracts (
      address       TEXT    PRIMARY KEY,
      creator       TEXT    NOT NULL,
      tx_from       TEXT    NOT NULL,
      tx_to         TEXT,
      tx_hash       TEXT    NOT NULL,
      block_number  INTEGER NOT NULL,
      block_time    INTEGER NOT NULL,
      kind          TEXT    NOT NULL CHECK(kind IN ('direct','create','create2','manual')),
      code_kind     TEXT    NOT NULL CHECK(code_kind IN ('runtime','init')),
      code_size     INTEGER NOT NULL,
      code_hash     TEXT    NOT NULL,
      skeleton_hash TEXT    NOT NULL,
      proxy_impl    TEXT,
      reason        TEXT    CHECK(reason IN ('watched','similar','manual')),
      is_reference  INTEGER NOT NULL DEFAULT 0,
      label         TEXT    NOT NULL DEFAULT '',
      match_address TEXT,
      match_score   REAL,
      created_at    INTEGER NOT NULL DEFAULT (unixepoch())
    )
  `);
  // is_reference is a legacy column: a contract marked by hand before the merge of the
  // references into the kept contracts. Such a row gets the reason `manual`.
  db.exec(`UPDATE contracts SET reason = 'manual' WHERE is_reference = 1 AND reason IS NULL`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_contracts_tx_from ON contracts (tx_from)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_contracts_creator ON contracts (creator)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_contracts_tx_to ON contracts (tx_to)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_contracts_skeleton ON contracts (skeleton_hash)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_contracts_code_hash ON contracts (code_hash)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_contracts_block ON contracts (block_number)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_contracts_block_time ON contracts (block_time)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS bytecodes (
      code_hash TEXT PRIMARY KEY,
      code      BLOB NOT NULL
    )
  `);

  // tx_input is NULL if the node did not give the transaction; storage is a JSON list of
  // [slot, value] pairs, NULL if the node could not trace the transaction
  db.exec(`
    CREATE TABLE IF NOT EXISTS creation_data (
      address   TEXT PRIMARY KEY,
      init_code BLOB NOT NULL,
      tx_input  BLOB,
      storage   TEXT
    )
  `);

  // exactly one of source and error is set
  db.exec(`
    CREATE TABLE IF NOT EXISTS decompilations (
      code_hash  TEXT PRIMARY KEY,
      decompiler TEXT NOT NULL,
      source     TEXT,
      error      TEXT
    )
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )
  `);

  logger.info({ dbPath: path }, 'Database initialized');
  return db;
};
