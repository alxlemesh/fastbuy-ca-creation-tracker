/**
 * @import { Database } from 'better-sqlite3'
 * @import { KeyValueStore } from '#src/app/types/core.ts'
 */

/**
 * Creates the store of string values in the table `settings`.
 * @param {Database} db
 * @returns {KeyValueStore}
 */
export const createKeyValueStore = (db) => {
  const stmtGet = db.prepare('SELECT value FROM settings WHERE key = ?');
  const stmtSet = db.prepare(`
    INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `);

  return {
    get: (key) => /** @type {{ value: string } | undefined} */ (stmtGet.get(key))?.value,
    set: (key, value) => {
      stmtSet.run(key, value);
    },
  };
};
