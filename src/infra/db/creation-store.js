/**
 * @import { Database } from 'better-sqlite3'
 * @import { CreationData, Hex, StorageSlot } from '#src/app/domain/types.ts'
 * @import { CreationStore } from '#src/app/types/core.ts'
 */

/* eslint-disable camelcase */

/**
 * @typedef {Object} CreationRow
 * @property {Buffer} init_code
 * @property {Buffer | null} tx_input
 * @property {string | null} storage JSON list of [slot, value] pairs
 */

/** @param {Hex} hex */
const toBlob = (hex) => Buffer.from(hex.slice(2), 'hex');

/**
 * @param {Buffer} blob
 * @returns {Hex}
 */
const fromBlob = (blob) => `0x${blob.toString('hex')}`;

/**
 * @param {string} json
 * @returns {StorageSlot[]}
 */
const parseStorage = (json) =>
  /** @type {[Hex, Hex][]} */ (JSON.parse(json)).map(([slot, value]) => ({ slot, value }));

/**
 * Creates the store of what the tracker read about the creations of the kept contracts.
 * ContractStore deletes a record with its contract.
 * @param {Database} db
 * @returns {CreationStore}
 */
export const createCreationStore = (db) => {
  const stmtInsert = db.prepare(
    'INSERT OR IGNORE INTO creation_data (address, init_code) VALUES (?, ?)',
  );
  const stmtSaveState = db.prepare(
    'UPDATE creation_data SET tx_input = @tx_input, storage = @storage WHERE address = @address',
  );
  const stmtOne = db.prepare(
    'SELECT init_code, tx_input, storage FROM creation_data WHERE address = ?',
  );

  return {
    insert: (address, initCode) => {
      stmtInsert.run(address, toBlob(initCode));
    },

    saveState: (address, { txInput, storage }) => {
      stmtSaveState.run({
        address,
        tx_input: txInput === null ? null : toBlob(txInput),
        storage: storage && JSON.stringify(storage.map(({ slot, value }) => [slot, value])),
      });
    },

    get: (address) => {
      const row = /** @type {CreationRow | undefined} */ (stmtOne.get(address));
      if (!row) return undefined;
      /** @type {CreationData} */
      const creation = {
        initCode: fromBlob(row.init_code),
        txInput: row.tx_input && fromBlob(row.tx_input),
        storage: row.storage === null ? null : parseStorage(row.storage),
      };
      return creation;
    },
  };
};
