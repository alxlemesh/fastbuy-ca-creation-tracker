/**
 * @import { Database } from 'better-sqlite3'
 * @import { Contract, Hex } from '#src/app/domain/types.ts'
 * @import { ContractStore } from '#src/app/types/core.ts'
 */

/* eslint-disable camelcase */

/**
 * Contract in the database.
 * @typedef {Object} ContractRow
 * @property {string} address
 * @property {string} creator
 * @property {string} tx_from
 * @property {string | null} tx_to
 * @property {string} tx_hash
 * @property {number} block_number
 * @property {number} block_time
 * @property {Contract['kind']} kind
 * @property {Contract['codeKind']} code_kind
 * @property {number} code_size
 * @property {string} code_hash
 * @property {string} skeleton_hash
 * @property {string | null} proxy_impl
 * @property {Contract['reason']} reason
 * @property {string} label
 * @property {string | null} match_address
 * @property {number | null} match_score
 */

const COLUMNS = `
  c.address, c.creator, c.tx_from, c.tx_to, c.tx_hash, c.block_number, c.block_time, c.kind,
  c.code_kind, c.code_size, c.code_hash, c.skeleton_hash, c.proxy_impl, c.reason,
  c.label, c.match_address, c.match_score
`;

/**
 * The contract `c` has a reason to stay: `prune` does not delete it, and new code is compared
 * with it.
 */
const IS_KEPT = '(c.reason IS NOT NULL)';

/** @type {(row: ContractRow) => Contract} */
const contractFromRow = (row) =>
  /** @type {Contract} */ ({
    address: row.address,
    creator: row.creator,
    txFrom: row.tx_from,
    txTo: row.tx_to,
    txHash: row.tx_hash,
    blockNumber: row.block_number,
    blockTime: row.block_time,
    kind: row.kind,
    codeKind: row.code_kind,
    codeSize: row.code_size,
    codeHash: row.code_hash,
    skeletonHash: row.skeleton_hash,
    proxyImpl: row.proxy_impl,
    reason: row.reason,
    label: row.label,
    matchAddress: row.match_address,
    matchScore: row.match_score,
  });

/** @param {Hex} code */
const toBlob = (code) => Buffer.from(code.slice(2), 'hex');

/**
 * @param {Buffer} blob
 * @returns {Hex}
 */
const fromBlob = (blob) => `0x${blob.toString('hex')}`;

/**
 * Creates the store of the recorded contracts and of their code.
 * @param {Database} db
 * @returns {ContractStore}
 */
export const createContractStore = (db) => {
  const stmtInsert = db.prepare(`
    INSERT OR IGNORE INTO contracts (
      address, creator, tx_from, tx_to, tx_hash, block_number, block_time, kind, code_kind,
      code_size, code_hash, skeleton_hash, proxy_impl, reason, label, match_address,
      match_score
    ) VALUES (
      @address, @creator, @tx_from, @tx_to, @tx_hash, @block_number, @block_time, @kind,
      @code_kind, @code_size, @code_hash, @skeleton_hash, @proxy_impl, @reason, @label,
      @match_address, @match_score
    )
  `);
  const stmtInsertCode = db.prepare(
    'INSERT OR IGNORE INTO bytecodes (code_hash, code) VALUES (?, ?)',
  );
  const stmtCode = db.prepare('SELECT code FROM bytecodes WHERE code_hash = ?');
  const stmtOne = db.prepare(`SELECT ${COLUMNS} FROM contracts c WHERE c.address = ?`);
  const stmtReferences = db.prepare(`
    SELECT ${COLUMNS}, b.code FROM contracts c
    JOIN bytecodes b ON b.code_hash = c.code_hash
    WHERE ${IS_KEPT}
  `);
  const stmtByParty = db.prepare(`
    SELECT ${COLUMNS} FROM contracts c
    WHERE c.tx_from = @party OR c.creator = @party OR c.tx_to = @party
    ORDER BY c.block_number DESC, c.rowid DESC
  `);
  const stmtRecent = db.prepare(`
    SELECT ${COLUMNS} FROM contracts c
    WHERE (@party IS NULL OR c.tx_from = @party OR c.creator = @party OR c.tx_to = @party)
      AND (@kept_only = 0 OR ${IS_KEPT})
    ORDER BY c.block_number DESC, c.rowid DESC
    LIMIT @limit OFFSET @offset
  `);
  const stmtClones = db.prepare(
    'SELECT COUNT(*) AS count FROM contracts WHERE skeleton_hash = ? AND address != ?',
  );
  const stmtDeployerStats = db.prepare(`
    SELECT COUNT(*) AS count, COALESCE(MAX(block_time), 0) AS last_block_time
    FROM contracts WHERE tx_from = ? AND address != ?
  `);
  const stmtSetReason = db.prepare('UPDATE contracts SET reason = ? WHERE address = ?');
  const stmtSetLabel = db.prepare('UPDATE contracts SET label = ? WHERE address = ?');
  const stmtDelete = db.prepare('DELETE FROM contracts WHERE address = ?');
  const stmtDeleteByParty = db.prepare(
    'DELETE FROM contracts WHERE tx_from = @party OR creator = @party OR tx_to = @party',
  );
  const stmtCount = db.prepare(`
    SELECT COUNT(*) AS total, COALESCE(SUM(${IS_KEPT}), 0) AS kept FROM contracts c
  `);
  const stmtPrune = db.prepare(
    `DELETE FROM contracts AS c WHERE c.block_time < ? AND NOT ${IS_KEPT}`,
  );
  // what belongs to a contract or to its code goes with the last contract that has it
  const stmtsPruneOrphans = [
    'DELETE FROM bytecodes WHERE code_hash NOT IN (SELECT code_hash FROM contracts)',
    'DELETE FROM decompilations WHERE code_hash NOT IN (SELECT code_hash FROM contracts)',
    'DELETE FROM creation_data WHERE address NOT IN (SELECT address FROM contracts)',
  ].map((sql) => db.prepare(sql));
  const pruneOrphans = () => stmtsPruneOrphans.forEach((statement) => statement.run());

  const insertWithCode = db.transaction(
    /**
     * @param {Contract} contract
     * @param {Hex | null} code
     */
    (contract, code) => {
      const { changes } = stmtInsert.run({
        address: contract.address,
        creator: contract.creator,
        tx_from: contract.txFrom,
        tx_to: contract.txTo,
        tx_hash: contract.txHash,
        block_number: contract.blockNumber,
        block_time: contract.blockTime,
        kind: contract.kind,
        code_kind: contract.codeKind,
        code_size: contract.codeSize,
        code_hash: contract.codeHash,
        skeleton_hash: contract.skeletonHash,
        proxy_impl: contract.proxyImpl,
        reason: contract.reason,
        label: contract.label,
        match_address: contract.matchAddress,
        match_score: contract.matchScore,
      });
      if (changes > 0 && code) stmtInsertCode.run(contract.codeHash, toBlob(code));
      return changes > 0;
    },
  );

  const pruneWithCodes = db.transaction((/** @type {number} */ beforeBlockTime) => {
    const { changes } = stmtPrune.run(beforeBlockTime);
    if (changes > 0) pruneOrphans();
    return changes;
  });

  /**
   * Runs a delete statement and deletes what no contract has after it: code, decompilations
   * and creation data.
   * @param {import('better-sqlite3').Statement} statement
   * @param {unknown} parameter
   * @returns {number} number of the deleted contracts
   */
  const deleteWithCodes = db.transaction((statement, parameter) => {
    const { changes } = statement.run(parameter);
    if (changes > 0) pruneOrphans();
    return changes;
  });

  return {
    insert: (contract, code) => insertWithCode(contract, code),

    get: (address) => {
      const row = /** @type {ContractRow | undefined} */ (stmtOne.get(address));
      return row && contractFromRow(row);
    },

    readCode: (codeHash) => {
      const row = /** @type {{ code: Buffer } | undefined} */ (stmtCode.get(codeHash));
      return row && fromBlob(row.code);
    },

    saveCode: (codeHash, code) => {
      stmtInsertCode.run(codeHash, toBlob(code));
    },

    listReferences: () =>
      /** @type {(ContractRow & { code: Buffer })[]} */ (stmtReferences.all()).map((row) => ({
        contract: contractFromRow(row),
        code: fromBlob(row.code),
      })),

    listByParty: (address) =>
      /** @type {ContractRow[]} */ (stmtByParty.all({ party: address })).map(contractFromRow),

    listRecent: ({ limit, offset = 0, party, keptOnly = false }) =>
      /** @type {ContractRow[]} */ (
        stmtRecent.all({ limit, offset, party: party ?? null, kept_only: keptOnly ? 1 : 0 })
      ).map(contractFromRow),

    countClones: (skeletonHash, exceptAddress) =>
      /** @type {{ count: number }} */ (stmtClones.get(skeletonHash, exceptAddress)).count,

    getDeployerStats: (deployer, exceptAddress) => {
      const row = /** @type {{ count: number, last_block_time: number }} */ (
        stmtDeployerStats.get(deployer, exceptAddress)
      );
      return { count: row.count, lastBlockTime: row.last_block_time };
    },

    setReason: (address, reason) => {
      stmtSetReason.run(reason, address);
    },

    setLabel: (address, label) => {
      stmtSetLabel.run(label, address);
    },

    delete: (address) => deleteWithCodes(stmtDelete, address) > 0,

    deleteByParty: (address) => deleteWithCodes(stmtDeleteByParty, { party: address }),

    count: () => /** @type {{ total: number, kept: number }} */ (stmtCount.get()),

    prune: (beforeBlockTime) => pruneWithCodes(beforeBlockTime),
  };
};
