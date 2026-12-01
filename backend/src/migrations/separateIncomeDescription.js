// ============================================
// Safe, Repeatable Migration:
// Separate Income Category (source) and Description
// ============================================
const fs = require('fs');
const path = require('path');

require('dotenv').config({ path: path.resolve(__dirname, '../../../.env') });
const pool = require('../config/db');

const DELIMITER = ' — ';

/**
 * Capture full table snapshots and balance checksums before running migration.
 * Saves JSON backup under database/backups/ (gitignored).
 */
async function createPreMigrationBackup(connection) {
  const backupDir = path.resolve(__dirname, '../../../database/backups');
  fs.mkdirSync(backupDir, { recursive: true });

  const [
    [txRows],
    [incomeRows],
    [expenseRows],
    [receiptRows],
    [balanceRows],
    [summaryRows]
  ] = await Promise.all([
    connection.query('SELECT * FROM transactions ORDER BY id ASC'),
    connection.query('SELECT * FROM income ORDER BY id ASC'),
    connection.query('SELECT * FROM expenses ORDER BY id ASC'),
    connection.query('SELECT * FROM receipts ORDER BY id ASC'),
    connection.query('SELECT * FROM total_balance'),
    connection.query(`
      SELECT type, COUNT(*)::INT AS count, COALESCE(SUM(amount), 0)::TEXT AS total
      FROM transactions
      GROUP BY type
      ORDER BY type
    `)
  ]);

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupFile = path.join(backupDir, `pre_income_migration_${stamp}.json`);
  const snapshot = {
    createdAt: new Date().toISOString(),
    balance: balanceRows[0],
    summaryByType: summaryRows,
    counts: {
      transactions: txRows.length,
      income: incomeRows.length,
      expenses: expenseRows.length,
      receipts: receiptRows.length
    },
    tables: {
      transactions: txRows,
      income: incomeRows,
      expenses: expenseRows,
      receipts: receiptRows
    }
  };

  fs.writeFileSync(backupFile, JSON.stringify(snapshot, null, 2), 'utf8');
  return {
    backupFile,
    balance: balanceRows[0],
    summaryByType: summaryRows,
    expenseCount: expenseRows.length
  };
}

/**
 * Safely split a combined income source value on the first established delimiter (' — ').
 * Preserves the full remainder (including subsequent punctuation or delimiters) as description.
 * Returns null when the string cannot be cleanly separated.
 */
function splitCombinedIncomeValue(rawSource) {
  if (typeof rawSource !== 'string') return null;
  const idx = rawSource.indexOf(DELIMITER);
  if (idx === -1) return null;

  const category = rawSource.slice(0, idx).trim();
  const description = rawSource.slice(idx + DELIMITER.length).trim();
  if (!category || !description) return null;

  return { category, description };
}

/**
 * Execute repeatable transactional migration to populate income.description.
 */
async function runMigration() {
  const connection = await pool.getConnection();
  const report = {
    backupFile: null,
    totalIncomeRows: 0,
    migratedCount: 0,
    alreadyMigratedCount: 0,
    manualReviewCount: 0,
    migratedSamples: [],
    manualReview: [],
    totalsBefore: null,
    totalsAfter: null
  };

  try {
    const preSnapshot = await createPreMigrationBackup(connection);
    report.backupFile = preSnapshot.backupFile;
    report.totalsBefore = {
      balance: preSnapshot.balance,
      summaryByType: preSnapshot.summaryByType,
      expenseCount: preSnapshot.expenseCount
    };

    await connection.beginTransaction();

    await connection.query('ALTER TABLE income ADD COLUMN IF NOT EXISTS description TEXT');
    await connection.query('CREATE INDEX IF NOT EXISTS idx_income_source ON income (source)');

    const [rows] = await connection.query(`
      SELECT
        i.id AS income_id,
        i.transaction_id,
        i.source,
        i.description,
        t.amount::TEXT AS amount,
        TO_CHAR(t.date, 'YYYY-MM-DD') AS date
      FROM income i
      JOIN transactions t ON t.id = i.transaction_id
      ORDER BY i.id ASC
    `);

    report.totalIncomeRows = rows.length;

    for (const row of rows) {
      if (row.description !== null && row.description !== undefined) {
        if (typeof row.source === 'string' && row.source.includes(DELIMITER)) {
          report.manualReview.push({
            income_id: row.income_id,
            transaction_id: row.transaction_id,
            date: row.date,
            amount: row.amount,
            source: row.source,
            description: row.description,
            reason: 'Description already set while source still contains delimiter'
          });
        } else {
          report.alreadyMigratedCount += 1;
        }
        continue;
      }

      const parsed = splitCombinedIncomeValue(row.source);
      if (!parsed) {
        report.manualReview.push({
          income_id: row.income_id,
          transaction_id: row.transaction_id,
          date: row.date,
          amount: row.amount,
          source: row.source,
          reason: 'Cannot safely parse: missing valid " — " delimiter with non-empty category and description'
        });
        continue;
      }

      await connection.query(
        'UPDATE income SET source = ?, description = ? WHERE id = ?',
        [parsed.category, parsed.description, row.income_id]
      );

      report.migratedCount += 1;
      report.migratedSamples.push({
        income_id: row.income_id,
        transaction_id: row.transaction_id,
        before_source: row.source,
        after_source: parsed.category,
        after_description: parsed.description
      });
    }

    report.manualReviewCount = report.manualReview.length;

    await connection.commit();

    // Verify post-migration balances, counts, expenses, and uniqueness
    const [
      [postBalRows],
      [postSumRows],
      [postExpRows],
      [dupRows]
    ] = await Promise.all([
      connection.query('SELECT * FROM total_balance'),
      connection.query(`
        SELECT type, COUNT(*)::INT AS count, COALESCE(SUM(amount), 0)::TEXT AS total
        FROM transactions
        GROUP BY type
        ORDER BY type
      `),
      connection.query('SELECT COUNT(*)::INT AS count FROM expenses'),
      connection.query('SELECT transaction_id FROM income GROUP BY transaction_id HAVING COUNT(*) > 1')
    ]);

    report.totalsAfter = {
      balance: postBalRows[0],
      summaryByType: postSumRows,
      expenseCount: postExpRows[0].count,
      duplicateIncomeTxCount: dupRows.length
    };

    if (
      String(report.totalsBefore.balance.total_income) !== String(report.totalsAfter.balance.total_income) ||
      String(report.totalsBefore.balance.total_expenses) !== String(report.totalsAfter.balance.total_expenses) ||
      String(report.totalsBefore.balance.remaining_balance) !== String(report.totalsAfter.balance.remaining_balance) ||
      report.totalsBefore.expenseCount !== report.totalsAfter.expenseCount ||
      dupRows.length > 0
    ) {
      throw new Error('Post-migration verification failed: balance, counts, or uniqueness mismatch!');
    }

    return report;
  } catch (err) {
    try { await connection.rollback(); } catch (_) {}
    throw err;
  } finally {
    connection.release();
  }
}

if (require.main === module) {
  runMigration()
    .then(async (report) => {
      console.log('=== INCOME MIGRATION REPORT ===');
      console.log('Backup created:', report.backupFile);
      console.log('Total income rows inspected:', report.totalIncomeRows);
      console.log('Successfully migrated:', report.migratedCount);
      console.log('Already migrated (skipped):', report.alreadyMigratedCount);
      console.log('Flagged for manual review (untouched):', report.manualReviewCount);
      console.log('Totals BEFORE:', JSON.stringify(report.totalsBefore));
      console.log('Totals AFTER:', JSON.stringify(report.totalsAfter));
      if (report.manualReview.length > 0) {
        console.log('Manual review records:', JSON.stringify(report.manualReview, null, 2));
      }
      await pool.end();
    })
    .catch(async (err) => {
      console.error('Migration aborted:', err);
      await pool.end();
      process.exit(1);
    });
}

module.exports = { runMigration, splitCombinedIncomeValue };
