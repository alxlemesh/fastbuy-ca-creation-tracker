/**
 * @import { Database } from 'better-sqlite3'
 * @import { Decompilation } from '#src/app/domain/types.ts'
 * @import { DecompilationStore } from '#src/app/types/core.ts'
 */

/**
 * Creates the cache of the decompiler results. ContractStore deletes a result with the last
 * contract that has the code.
 * @param {Database} db
 * @returns {DecompilationStore}
 */
export const createDecompilationStore = (db) => {
  const stmtOne = db.prepare(
    'SELECT source, error FROM decompilations WHERE code_hash = ? AND decompiler = ?',
  );
  const stmtSave = db.prepare(`
    INSERT INTO decompilations (code_hash, decompiler, source, error)
    VALUES (@codeHash, @decompiler, @source, @error)
    ON CONFLICT (code_hash) DO UPDATE SET
      decompiler = excluded.decompiler, source = excluded.source, error = excluded.error
  `);

  return {
    get: (codeHash, decompiler) =>
      /** @type {Decompilation | undefined} */ (stmtOne.get(codeHash, decompiler)),

    save: (codeHash, decompiler, { source, error }) => {
      stmtSave.run({ codeHash, decompiler, source, error });
    },
  };
};
