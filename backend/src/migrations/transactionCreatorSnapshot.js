const pool = require('../config/db');

let migrationPromise;

function ensureTransactionCreatorSnapshot() {
  if (!migrationPromise) {
    migrationPromise = (async () => {
      await pool.query(`
        ALTER TABLE transactions
        ADD COLUMN IF NOT EXISTS created_by_name TEXT
      `);

      await pool.query(`
        UPDATE transactions AS t
        SET created_by_name = u.name
        FROM users AS u
        WHERE u.id = t.user_id
          AND NULLIF(BTRIM(t.created_by_name), '') IS NULL
      `);
    })().catch((error) => {
      migrationPromise = null;
      throw error;
    });
  }

  return migrationPromise;
}

module.exports = ensureTransactionCreatorSnapshot;
