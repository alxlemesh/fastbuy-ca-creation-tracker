import { ADDRESS_RE, toAddress } from '#src/utils/to-address.js';
import TypedEmitter from '#src/utils/typed-emitter.js';

/**
 * @import { Database } from 'better-sqlite3'
 * @import { WatchEntry } from '#src/app/domain/types.ts'
 * @import { WatchlistEvents } from '#src/app/types/core.ts'
 */

/* eslint-disable camelcase */

/**
 * WatchEntry in the database.
 * @typedef {Object} WatchRow
 * @property {string} address
 * @property {string} label
 * @property {string} added_by
 * @property {number} added_at
 */

/** @type {(row: WatchRow) => WatchEntry} */
const entryFromRow = (row) => ({
  address: toAddress(row.address),
  label: row.label,
  addedBy: row.added_by,
  addedAt: row.added_at,
});

/**
 * Watched addresses: persistent in the table `watchlist` and in a `Map` in memory. `add` and
 * `remove` write to the two places, so the next block scan sees the change.
 *
 * The block scan calls only `has()` and `get()`: a read from memory without I/O.
 *
 * @extends {TypedEmitter<WatchlistEvents>}
 */
export class WatchlistStore extends TypedEmitter {
  /** @type {Map<string, WatchEntry>} */
  #entries = new Map();

  #stmtAll;
  #stmtOne;
  #stmtUpsert;
  #stmtDelete;

  /**
   * @param {Database} db
   */
  constructor(db) {
    super();

    this.#stmtAll = db.prepare(`
      SELECT address, label, added_by, added_at
      FROM watchlist ORDER BY added_at, rowid
    `);

    this.#stmtOne = db.prepare(`
      SELECT address, label, added_by, added_at FROM watchlist WHERE address = ?
    `);

    this.#stmtUpsert = db.prepare(`
      INSERT INTO watchlist (address, label, added_by) VALUES (@address, @label, @added_by)
      ON CONFLICT(address) DO UPDATE SET label = excluded.label
    `);

    this.#stmtDelete = db.prepare('DELETE FROM watchlist WHERE address = ?');

    for (const row of /** @type {WatchRow[]} */ (this.#stmtAll.all())) {
      this.#entries.set(row.address, entryFromRow(row));
    }
  }

  get size() {
    return this.#entries.size;
  }

  /**
   * @param {string} address
   * @returns {boolean}
   */
  has = (address) => this.#entries.has(address.toLowerCase());

  /**
   * @param {string} address
   * @returns {WatchEntry | undefined}
   */
  get(address) {
    return this.#entries.get(address.toLowerCase());
  }

  /**
   * All the entries, oldest first.
   * @returns {WatchEntry[]}
   */
  list() {
    return [...this.#entries.values()];
  }

  /**
   * Adds an address. A second call for the same address changes only the label and does not
   * emit `Changed`.
   *
   * @param {Object} param
   * @param {string} param.address
   * @param {string} [param.label]
   * @param {string} [param.addedBy]
   * @returns {{ok: true, entry: WatchEntry, isNew: boolean} | {ok: false, reason: string}}
   */
  add({ address, label = '', addedBy = '' }) {
    if (!ADDRESS_RE.test(address)) return { ok: false, reason: 'invalid address' };

    const normalized = toAddress(address);
    const isNew = !this.#entries.has(normalized);
    this.#stmtUpsert.run({ address: normalized, label, added_by: addedBy });
    const entry = entryFromRow(/** @type {WatchRow} */ (this.#stmtOne.get(normalized)));
    this.#entries.set(normalized, entry);

    if (isNew) this.emit('Changed', { action: 'add', address: normalized });
    return { ok: true, entry, isNew };
  }

  /**
   * @param {string} address
   * @returns {{ok: true} | {ok: false, reason: string}}
   */
  remove(address) {
    if (!ADDRESS_RE.test(address)) return { ok: false, reason: 'invalid address' };

    const normalized = toAddress(address);
    const { changes } = this.#stmtDelete.run(normalized);
    this.#entries.delete(normalized);

    if (changes === 0) return { ok: false, reason: 'address is not on the watchlist' };

    this.emit('Changed', { action: 'remove', address: normalized });
    return { ok: true };
  }
}
