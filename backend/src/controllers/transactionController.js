// ============================================
// Transaction Controller
// Full CRUD for income and expenses
// ============================================
const { body, query, validationResult } = require('express-validator');
const pool = require('../config/db');
const ensureTransactionCreatorSnapshot = require('../migrations/transactionCreatorSnapshot');

// Ensure income.description column and source index exist even on fresh environments
async function ensureIncomeDescriptionSchema() {
  try {
    await ensureTransactionCreatorSnapshot();
    await pool.query('ALTER TABLE income ADD COLUMN IF NOT EXISTS description TEXT');
    await pool.query('CREATE INDEX IF NOT EXISTS idx_income_source ON income (source)');
  } catch (err) {
    console.warn('Income schema check note:', err.message);
  }
}
const incomeSchemaReady = ensureIncomeDescriptionSchema();

function normalizeIncomeSource(source, category) {
  if (typeof source === 'string' && source.trim()) return source.trim();
  if (typeof category === 'string' && category.trim()) return category.trim();
  return '';
}

function normalizeDescription(description) {
  if (typeof description !== 'string') return null;
  const trimmed = description.trim();
  return trimmed.length > 0 ? trimmed : null;
}

// Validation rules for creating/updating transactions
const transactionValidation = [
  body('type').isIn(['income', 'expense']).withMessage('Type must be income or expense'),
  body('amount').isFloat({ min: 0.01 }).withMessage('Amount must be a positive number'),
  body('date').isISO8601().withMessage('Valid date required (YYYY-MM-DD)'),
  body('source').custom((value, { req }) => {
    if (req.body.type !== 'income') return true;
    const resolved = normalizeIncomeSource(value, req.body.category);
    if (!resolved) {
      throw new Error('Category/source required for income');
    }
    if (resolved.length > 255) {
      throw new Error('Income category/source must be 255 characters or less');
    }
    return true;
  }),
  body('category').if(body('type').equals('expense')).trim().notEmpty().withMessage('Category required for expense'),
  body('description').optional({ nullable: true }).isString().withMessage('Description must be text')
];

/**
 * Build shared SQL WHERE filter clause and bound parameters for transaction queries.
 * Uses case-insensitive ILIKE for category/source/description and exact match for numeric amounts.
 */
function buildTransactionFilters({ type, category, source, startDate, endDate, search }) {
  const clauses = [];
  const params = [];

  if (type) {
    clauses.push('t.type = ?');
    params.push(type);
  }
  if (source) {
    clauses.push('LOWER(TRIM(i.source)) = LOWER(?)');
    params.push(String(source).trim());
  }
  if (category) {
    clauses.push('(e.category = ? OR LOWER(TRIM(i.source)) = LOWER(?))');
    params.push(category, String(category).trim());
  }
  if (startDate) {
    clauses.push('t.date >= ?');
    params.push(startDate);
  }
  if (endDate) {
    clauses.push('t.date <= ?');
    params.push(endDate);
  }

  const trimmedSearch = typeof search === 'string' ? search.trim() : '';
  if (trimmedSearch) {
    const normalizedAmount = trimmedSearch.replace(/^₱\s*/i, '').replace(/,/g, '').trim();
    const isNumeric = /^(?:\d+(?:\.\d+)?|\.\d+)$/.test(normalizedAmount);
    const parsedAmount = isNumeric ? Number(normalizedAmount) : NaN;
    const hasExactAmount = isNumeric && Number.isFinite(parsedAmount) && parsedAmount >= 0 && parsedAmount <= 999999999.99;

    if (hasExactAmount) {
      const escaped = trimmedSearch.replace(/[!%_]/g, '!$&');
      const searchVal = `%${escaped}%`;
      clauses.push("(i.source ILIKE ? ESCAPE '!' OR i.description ILIKE ? ESCAPE '!' OR e.description ILIKE ? ESCAPE '!' OR e.category ILIKE ? ESCAPE '!' OR t.amount = ?)");
      params.push(searchVal, searchVal, searchVal, searchVal, parsedAmount);
    } else {
      const tokens = trimmedSearch.split(/\s+/).filter(Boolean).slice(0, 6);
      for (const token of tokens) {
        const escaped = token.replace(/[!%_]/g, '!$&');
        const searchVal = `%${escaped}%`;
        clauses.push("(i.source ILIKE ? ESCAPE '!' OR i.description ILIKE ? ESCAPE '!' OR e.description ILIKE ? ESCAPE '!' OR e.category ILIKE ? ESCAPE '!')");
        params.push(searchVal, searchVal, searchVal, searchVal);
      }
    }
  }

  return {
    filterSql: clauses.length > 0 ? ` AND ${clauses.join(' AND ')}` : '',
    filterParams: params
  };
}

// GET /api/transactions — List all (with filters)
async function getAll(req, res) {
  try {
    await incomeSchemaReady;
    const { sort, order, page, limit } = req.query;
    const { filterSql, filterParams } = buildTransactionFilters(req.query);

    let sql = `
      SELECT 
        t.id, t.type, t.amount, t.date, t.created_at, t.user_id,
        COALESCE(NULLIF(t.created_by_name, ''), u.name, 'Officer') AS user_name,
        i.source,
        e.category,
        COALESCE(i.description, e.description) AS description,
        r.id AS receipt_id
      FROM transactions t
      LEFT JOIN users u ON u.id = t.user_id
      LEFT JOIN income i ON i.transaction_id = t.id
      LEFT JOIN expenses e ON e.transaction_id = t.id
      LEFT JOIN receipts r ON r.expense_id = e.id
      WHERE 1=1${filterSql}
    `;
    const params = [...filterParams];

    // Sorting
    const allowedSortCols = {
      date: 't.date',
      amount: 't.amount',
      type: 't.type',
      created_at: 't.created_at',
      user_name: "COALESCE(NULLIF(t.created_by_name, ''), u.name, 'Officer')"
    };
    const sortSQL = allowedSortCols[sort] || 't.date';
    const sortOrder = order === 'asc' ? 'ASC' : 'DESC';
    const orderClauses = [`${sortSQL} ${sortOrder}`];
    if (sortSQL !== 't.amount') orderClauses.push('t.amount DESC');
    if (sortSQL !== 't.date') orderClauses.push('t.date DESC');
    orderClauses.push(`t.id ${sortOrder}`);
    sql += ` ORDER BY ${orderClauses.join(', ')}`;

    // Pagination
    const pageNum = parseInt(page) || 1;
    const limitNum = parseInt(limit) || 50;
    const offset = (pageNum - 1) * limitNum;
    sql += ' LIMIT ? OFFSET ?';
    params.push(limitNum, offset);

    const [rows] = await pool.query(sql, params);

    // Get total count for pagination (matching all filters)
    const countSql = `
      SELECT COUNT(*) AS total 
      FROM transactions t
      LEFT JOIN income i ON i.transaction_id = t.id
      LEFT JOIN expenses e ON e.transaction_id = t.id
      WHERE 1=1${filterSql}
    `;
    const [countResult] = await pool.query(countSql, filterParams);

    res.json({
      success: true,
      data: rows,
      pagination: {
        page: pageNum,
        limit: limitNum,
        total: countResult[0].total
      }
    });
  } catch (error) {
    console.error('Get transactions error:', error);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
}

// GET /api/transactions/:id — Get single transaction
async function getOne(req, res) {
  try {
    await incomeSchemaReady;
    const [rows] = await pool.query(`
      SELECT 
        t.*, COALESCE(NULLIF(t.created_by_name, ''), u.name, 'Officer') AS user_name,
        i.source,
        e.category,
        COALESCE(i.description, e.description) AS description,
        r.id AS receipt_id
      FROM transactions t
      LEFT JOIN users u ON u.id = t.user_id
      LEFT JOIN income i ON i.transaction_id = t.id
      LEFT JOIN expenses e ON e.transaction_id = t.id
      LEFT JOIN receipts r ON r.expense_id = e.id
      WHERE t.id = ?
    `, [req.params.id]);

    if (rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Transaction not found.' });
    }

    res.json({ success: true, data: rows[0] });
  } catch (error) {
    console.error('Get transaction error:', error);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
}

// POST /api/transactions — Create new transaction
async function create(req, res) {
  await incomeSchemaReady;
  const connection = await pool.getConnection();
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, errors: errors.array() });
    }

    const { type, amount, date, source, category, description } = req.body;
    const cleanDesc = normalizeDescription(description);

    await connection.beginTransaction();

    // Insert parent transaction
    const [txResult] = await connection.query(`
      INSERT INTO transactions (type, amount, date, user_id, created_by_name)
      SELECT ?, ?, ?, id, name FROM users WHERE id = ?
    `, [type, amount, date, req.user.id]);
    if (!txResult.insertId) {
      throw new Error('Could not identify the officer who created this transaction.');
    }
    const transactionId = txResult.insertId;

    // Insert child record
    if (type === 'income') {
      const incomeSource = normalizeIncomeSource(source, category);
      await connection.query(
        'INSERT INTO income (transaction_id, source, description) VALUES (?, ?, ?)',
        [transactionId, incomeSource, cleanDesc]
      );
      await connection.commit();
      return res.status(201).json({
        success: true,
        message: 'Transaction created.',
        data: { id: transactionId, type, amount, date, source: incomeSource, description: cleanDesc }
      });
    } else {
      await connection.query(
        'INSERT INTO expenses (transaction_id, category, description) VALUES (?, ?, ?)',
        [transactionId, category.trim(), cleanDesc]
      );
      await connection.commit();
      return res.status(201).json({
        success: true,
        message: 'Transaction created.',
        data: { id: transactionId, type, amount, date, category: category.trim(), description: cleanDesc }
      });
    }
  } catch (error) {
    await connection.rollback();
    console.error('Create transaction error:', error);
    res.status(500).json({ success: false, message: 'Server error.' });
  } finally {
    connection.release();
  }
}

// PUT /api/transactions/:id — Update transaction
async function update(req, res) {
  await incomeSchemaReady;
  const connection = await pool.getConnection();
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, errors: errors.array() });
    }

    const { type, amount, date, source, category, description } = req.body;
    const hasDescriptionField = Object.prototype.hasOwnProperty.call(req.body, 'description');
    const explicitDesc = hasDescriptionField ? normalizeDescription(description) : undefined;
    const { id } = req.params;

    // Check if transaction exists
    const [existing] = await connection.query('SELECT * FROM transactions WHERE id = ?', [id]);
    if (existing.length === 0) {
      return res.status(404).json({ success: false, message: 'Transaction not found.' });
    }

    await connection.beginTransaction();

    // Update parent transaction
    await connection.query(
      'UPDATE transactions SET type = ?, amount = ?, date = ? WHERE id = ?',
      [type, amount, date, id]
    );

    const [incomeRows] = await connection.query('SELECT id, description FROM income WHERE transaction_id = ?', [id]);
    const [expenseRows] = await connection.query('SELECT id, description FROM expenses WHERE transaction_id = ?', [id]);

    if (type === 'income') {
      const incomeSource = normalizeIncomeSource(source, category);
      const fallbackDesc = incomeRows[0]?.description ?? expenseRows[0]?.description ?? null;
      const cleanDesc = hasDescriptionField ? explicitDesc : normalizeDescription(fallbackDesc);
      // Update income child row, or insert if missing
      if (incomeRows.length > 0) {
        await connection.query(
          'UPDATE income SET source = ?, description = ? WHERE transaction_id = ?',
          [incomeSource, cleanDesc, id]
        );
      } else {
        await connection.query(
          'INSERT INTO income (transaction_id, source, description) VALUES (?, ?, ?)',
          [id, incomeSource, cleanDesc]
        );
      }
      // Remove any leftover expense row (type switched)
      await connection.query('DELETE FROM expenses WHERE transaction_id = ?', [id]);
    } else {
      const fallbackDesc = expenseRows[0]?.description ?? incomeRows[0]?.description ?? null;
      const cleanDesc = hasDescriptionField ? explicitDesc : normalizeDescription(fallbackDesc);
      // Update expense child row, or insert if missing — PRESERVE existing row to keep receipt FK intact
      if (expenseRows.length > 0) {
        await connection.query(
          'UPDATE expenses SET category = ?, description = ? WHERE transaction_id = ?',
          [category.trim(), cleanDesc, id]
        );
      } else {
        await connection.query(
          'INSERT INTO expenses (transaction_id, category, description) VALUES (?, ?, ?)',
          [id, category.trim(), cleanDesc]
        );
      }
      // Remove any leftover income row (type switched)
      await connection.query('DELETE FROM income WHERE transaction_id = ?', [id]);
    }

    await connection.commit();

    res.json({ success: true, message: 'Transaction updated.' });
  } catch (error) {
    await connection.rollback();
    console.error('Update transaction error:', error);
    res.status(500).json({ success: false, message: 'Server error.' });
  } finally {
    connection.release();
  }
}

// DELETE /api/transactions/:id
async function remove(req, res) {
  try {
    const [result] = await pool.query('DELETE FROM transactions WHERE id = ?', [req.params.id]);

    if (result.affectedRows === 0) {
      return res.status(404).json({ success: false, message: 'Transaction not found.' });
    }

    res.json({ success: true, message: 'Transaction deleted.' });
  } catch (error) {
    console.error('Delete transaction error:', error);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
}

// POST /api/transactions/bulk-delete (Admin only)
async function bulkRemove(req, res) {
  try {
    const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const cleanIds = [...new Set(rawIds.map((v) => parseInt(v, 10)).filter((n) => Number.isInteger(n) && n > 0))];
    if (cleanIds.length === 0) {
      return res.status(400).json({ success: false, message: 'No valid transaction IDs provided.' });
    }
    if (cleanIds.length > 500) {
      return res.status(400).json({ success: false, message: 'Cannot delete more than 500 transactions at once.' });
    }

    const placeholders = cleanIds.map(() => '?').join(', ');
    const [result] = await pool.query(`DELETE FROM transactions WHERE id IN (${placeholders})`, cleanIds);
    const deletedCount = result.affectedRows || 0;

    res.json({
      success: true,
      deletedCount,
      message: `Deleted ${deletedCount} transaction${deletedCount === 1 ? '' : 's'}.`,
    });
  } catch (error) {
    console.error('Bulk delete transactions error:', error);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
}

// GET /api/dashboard/stats — Summary statistics
async function getStats(req, res) {
  try {
    await incomeSchemaReady;
    // Get total balance
    const [balance] = await pool.query('SELECT * FROM total_balance');

    // Get this month's data
    const now = new Date();
    const [monthly] = await pool.query(`
      SELECT 
        type,
        SUM(amount) AS total,
        COUNT(*) AS count
      FROM transactions
      WHERE EXTRACT(MONTH FROM date) = ? AND EXTRACT(YEAR FROM date) = ?
      GROUP BY type
    `, [now.getMonth() + 1, now.getFullYear()]);

    // Get recent transactions
    const [recent] = await pool.query(`
      SELECT t.id, t.type, t.amount, t.date,
             COALESCE(NULLIF(t.created_by_name, ''), u.name, 'Officer') AS user_name,
             i.source, e.category, COALESCE(i.description, e.description) AS description
      FROM transactions t
      LEFT JOIN users u ON u.id = t.user_id
      LEFT JOIN income i ON i.transaction_id = t.id
      LEFT JOIN expenses e ON e.transaction_id = t.id
      ORDER BY t.created_at DESC
      LIMIT 5
    `);

    // Get category breakdown
    const [categories] = await pool.query(`
      SELECT e.category, SUM(t.amount) AS total, COUNT(*) AS count
      FROM transactions t
      JOIN expenses e ON e.transaction_id = t.id
      WHERE t.type = 'expense'
      GROUP BY e.category
      ORDER BY total DESC
      LIMIT 5
    `);

    res.json({
      success: true,
      data: {
        balance: balance[0],
        monthly,
        recent,
        categories
      }
    });
  } catch (error) {
    console.error('Get stats error:', error);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
}

// GET /api/dashboard/chart — Chart data (monthly breakdown)
async function getChartData(req, res) {
  try {
    const { period } = req.query; // 'week', 'month', 'year'
    
    let sql;
    if (period === 'week') {
      sql = `
        SELECT date::date AS label,
               SUM(CASE WHEN type='income' THEN amount ELSE 0 END) AS income,
               SUM(CASE WHEN type='expense' THEN amount ELSE 0 END) AS expenses
        FROM transactions
        WHERE date >= CURRENT_DATE - INTERVAL '7 days'
        GROUP BY date::date
        ORDER BY label
      `;
    } else if (period === 'year') {
      sql = `
        SELECT TO_CHAR(date, 'YYYY-MM') AS label,
               SUM(CASE WHEN type='income' THEN amount ELSE 0 END) AS income,
               SUM(CASE WHEN type='expense' THEN amount ELSE 0 END) AS expenses
        FROM transactions
        WHERE date >= CURRENT_DATE - INTERVAL '12 months'
        GROUP BY TO_CHAR(date, 'YYYY-MM')
        ORDER BY label
      `;
    } else {
      // Default: month (last 30 days)
      sql = `
        SELECT date::date AS label,
               SUM(CASE WHEN type='income' THEN amount ELSE 0 END) AS income,
               SUM(CASE WHEN type='expense' THEN amount ELSE 0 END) AS expenses
        FROM transactions
        WHERE date >= CURRENT_DATE - INTERVAL '30 days'
        GROUP BY date::date
        ORDER BY label
      `;
    }

    const [rows] = await pool.query(sql);
    res.json({ success: true, data: rows });
  } catch (error) {
    console.error('Chart data error:', error);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
}

/**
 * Extract canonical income category/source name, handling legacy combined strings cleanly.
 */
function extractIncomeCategoryName(rawSource) {
  const rawName = (rawSource || 'Other').trim();
  // Legacy fallback for unmigrated combined entries (e.g. "Membership Fee — BSIT-1101")
  const delimiterMatch = rawName.match(/^([^—–:\-|•/]{3,})\s*[—–:\-|•/]/);
  if (delimiterMatch) return delimiterMatch[1].trim();
  const parenMatch = rawName.match(/^([^(]{3,})\s*\(/);
  if (parenMatch) return parenMatch[1].trim();
  return rawName;
}

// Dynamic grouping for income sources/categories
function groupIncomeSources(rows) {
  const groups = new Map();

  for (const row of rows) {
    const cleanKey = extractIncomeCategoryName(row.name);
    const amount = parseFloat(row.total) || 0;
    const count = parseInt(row.count) || 1;
    const lookupKey = cleanKey.toLowerCase();

    let existingKey = null;
    for (const k of groups.keys()) {
      if (k.toLowerCase() === lookupKey) {
        existingKey = k;
        break;
      }
    }

    const targetKey = existingKey || cleanKey;
    if (!groups.has(targetKey)) {
      groups.set(targetKey, {
        name: targetKey,
        total: 0,
        count: 0
      });
    }

    const g = groups.get(targetKey);
    g.total += amount;
    g.count += count;
  }

  return Array.from(groups.values()).map(g => ({
    name: g.name,
    total: Math.round(g.total * 100) / 100,
    count: g.count
  })).sort((a, b) => b.total - a.total);
}

// GET /api/transactions/dashboard/analytics — Financial Analytics endpoint
async function getAnalyticsData(req, res) {
  try {
    await incomeSchemaReady;
    let { startDate, endDate, groupBy, tab } = req.query;
    const rawFilterSource = typeof (req.query.source || req.query.incomeCategory) === 'string'
      ? (req.query.source || req.query.incomeCategory).trim()
      : '';
    const rawFilterCategory = typeof req.query.category === 'string' ? req.query.category.trim() : '';

    // Defaults: if no dates provided or if 'all', determine all-time range from DB
    if (!startDate || startDate === 'all' || !endDate || endDate === 'all') {
      const [minMaxRows] = await pool.query(`
        SELECT TO_CHAR(MIN(date), 'YYYY-MM-DD') AS "minDate",
               TO_CHAR(MAX(date), 'YYYY-MM-DD') AS "maxDate"
        FROM transactions
      `);
      const row = minMaxRows && minMaxRows[0] ? minMaxRows[0] : null;
      const minDate = row ? (row.minDate || row.mindate) : null;
      const maxDate = row ? (row.maxDate || row.maxdate) : null;

      if (minDate && maxDate) {
        if (!startDate || startDate === 'all') startDate = minDate;
        if (!endDate || endDate === 'all') endDate = maxDate;
      } else {
        const now = new Date();
        if (!startDate || startDate === 'all') startDate = `${now.getFullYear()}-01-01`;
        if (!endDate || endDate === 'all') endDate = `${now.getFullYear()}-12-31`;
      }
    }
    if (!groupBy || !['day', 'week', 'month', 'year'].includes(groupBy)) {
      groupBy = 'day';
    }
    if (!tab || !['cashflow', 'expenses', 'income', 'reports', 'activity'].includes(tab)) {
      tab = 'cashflow';
    }

    const filterSource = (tab === 'income' && rawFilterSource && rawFilterSource.toLowerCase() !== 'all')
      ? rawFilterSource
      : '';
    const filterExpenseCategory = (tab === 'expenses' && rawFilterCategory && rawFilterCategory.toLowerCase() !== 'all')
      ? rawFilterCategory
      : '';

    // Calculate previous period (same duration, immediately before startDate)
    const start = new Date(startDate);
    const end = new Date(endDate);
    const durationMs = end.getTime() - start.getTime();
    const prevEnd = new Date(start.getTime() - 86400000); // day before startDate
    const prevStart = new Date(prevEnd.getTime() - durationMs);
    const prevStartDate = prevStart.toISOString().slice(0, 10);
    const prevEndDate = prevEnd.toISOString().slice(0, 10);

    // ── 1. Chart Expressions ──
    let chartLabelExpr;
    let chartGroupExpr;
    if (groupBy === 'day') {
      chartLabelExpr = `TO_CHAR(t.date, 'YYYY-MM-DD')`;
      chartGroupExpr = `TO_CHAR(t.date, 'YYYY-MM-DD')`;
    } else if (groupBy === 'week') {
      chartLabelExpr = `TO_CHAR(DATE_TRUNC('week', t.date), 'YYYY-MM-DD')`;
      chartGroupExpr = `DATE_TRUNC('week', t.date)`;
    } else if (groupBy === 'month') {
      chartLabelExpr = `TO_CHAR(t.date, 'YYYY-MM')`;
      chartGroupExpr = `TO_CHAR(t.date, 'YYYY-MM')`;
    } else {
      chartLabelExpr = `TO_CHAR(t.date, 'YYYY')`;
      chartGroupExpr = `TO_CHAR(t.date, 'YYYY')`;
    }

    const incomeJoinSql = filterSource ? ' LEFT JOIN income inc ON inc.transaction_id = t.id' : '';
    const expenseJoinSql = filterExpenseCategory ? ' LEFT JOIN expenses filtered_exp ON filtered_exp.transaction_id = t.id' : '';
    const incomeAmountExpr = filterSource
      ? "CASE WHEN t.type = 'income' AND LOWER(TRIM(COALESCE(inc.source, ''))) = LOWER(?) THEN t.amount ELSE 0 END"
      : "CASE WHEN t.type = 'income' THEN t.amount ELSE 0 END";
    const expenseAmountExpr = filterExpenseCategory
      ? "CASE WHEN t.type = 'expense' AND LOWER(TRIM(COALESCE(NULLIF(filtered_exp.category, ''), 'Uncategorized'))) = LOWER(?) THEN t.amount ELSE 0 END"
      : "CASE WHEN t.type = 'expense' THEN t.amount ELSE 0 END";
    const makeRangeParams = (rangeStart, rangeEnd) => [
      ...(filterSource ? [filterSource] : []),
      ...(filterExpenseCategory ? [filterExpenseCategory] : []),
      rangeStart,
      rangeEnd
    ];
    const summaryParams = makeRangeParams(startDate, endDate);
    const prevParams = makeRangeParams(prevStartDate, prevEndDate);
    const chartConditions = [];
    const chartFilterParams = [];
    if (tab === 'expenses') {
      chartConditions.push("t.type = 'expense'");
      if (filterExpenseCategory) {
        chartConditions.push("LOWER(TRIM(COALESCE(NULLIF(filtered_exp.category, ''), 'Uncategorized'))) = LOWER(?)");
        chartFilterParams.push(filterExpenseCategory);
      }
    } else if (tab === 'income') {
      chartConditions.push("t.type = 'income'");
      if (filterSource) {
        chartConditions.push("LOWER(TRIM(COALESCE(inc.source, ''))) = LOWER(?)");
        chartFilterParams.push(filterSource);
      }
    }
    const chartFilterSql = chartConditions.length ? ` AND ${chartConditions.join(' AND ')}` : '';
    const chartParams = [...makeRangeParams(startDate, endDate), ...chartFilterParams];

    // ── 2. Run Database Queries in One Consolidated Parallel Batch ──
    const [
      [summaryRows],
      [remainingRows],
      [prevRows],
      [chartRows],
      [txRows]
    ] = await Promise.all([
      // A. Summary for selected period
      pool.query(`
        SELECT
          COALESCE(SUM(${incomeAmountExpr}), 0) AS "totalIncome",
          COALESCE(SUM(${expenseAmountExpr}), 0) AS "totalExpenses"
        FROM transactions t${incomeJoinSql}${expenseJoinSql}
        WHERE t.date >= ? AND t.date <= ?
      `, summaryParams),
      // B. Cumulative remaining balance up to endDate
      pool.query(`
        SELECT
          COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0) -
          COALESCE(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 0) AS "remainingBalance"
        FROM transactions
        WHERE date <= ?
      `, [endDate]),
      // C. Previous period summary for comparisons
      pool.query(`
        SELECT
          COALESCE(SUM(${incomeAmountExpr}), 0) AS "prevTotalIncome",
          COALESCE(SUM(${expenseAmountExpr}), 0) AS "prevTotalExpenses"
        FROM transactions t${incomeJoinSql}${expenseJoinSql}
        WHERE t.date >= ? AND t.date <= ?
      `, prevParams),
      // D. Chart aggregated series
      pool.query(`
        SELECT
          ${chartLabelExpr} AS label,
          COALESCE(SUM(${incomeAmountExpr}), 0) AS income,
          COALESCE(SUM(${expenseAmountExpr}), 0) AS expenses
        FROM transactions t${incomeJoinSql}${expenseJoinSql}
        WHERE t.date >= ? AND t.date <= ?${chartFilterSql}
        GROUP BY ${chartGroupExpr}
        ORDER BY ${chartGroupExpr}
      `, chartParams),
      // E. All transaction records with details (for breakdowns, recent, and yearly heatmaps)
      pool.query(`
        SELECT t.id, t.type, t.amount, TO_CHAR(t.date, 'YYYY-MM-DD') AS date,
               COALESCE(NULLIF(t.created_by_name, ''), u.name, 'Officer') AS user_name,
               i.source, e.category, COALESCE(i.description, e.description) AS description
        FROM transactions t
        LEFT JOIN users u ON u.id = t.user_id
        LEFT JOIN income i ON i.transaction_id = t.id
        LEFT JOIN expenses e ON e.transaction_id = t.id
        ORDER BY t.date ASC, t.id ASC
      `)
    ]);

    const totalIncome = parseFloat(summaryRows[0].totalIncome);
    const totalExpenses = parseFloat(summaryRows[0].totalExpenses);
    const netBalance = totalIncome - totalExpenses;
    const remainingBalance = parseFloat(remainingRows[0].remainingBalance);

    const prevTotalIncome = parseFloat(prevRows[0].prevTotalIncome);
    const prevTotalExpenses = parseFloat(prevRows[0].prevTotalExpenses);
    const prevNetBalance = prevTotalIncome - prevTotalExpenses;

    function safePercentChange(current, previous) {
      if (previous === 0 && current === 0) return 0;
      if (previous === 0) return null;
      return parseFloat((((current - previous) / previous) * 100).toFixed(2));
    }

    const comparison = {
      prevTotalIncome,
      prevTotalExpenses,
      prevNetBalance,
      incomeChange: safePercentChange(totalIncome, prevTotalIncome),
      expensesChange: safePercentChange(totalExpenses, prevTotalExpenses),
      netBalanceChange: safePercentChange(netBalance, prevNetBalance)
    };

    const chart = chartRows.map(r => ({
      label: r.label,
      income: parseFloat(r.income),
      expenses: parseFloat(r.expenses)
    }));

    // ── 3. High-Performance In-Memory Derivations (0ms) ──
    const calendarActivity = txRows.map(r => ({
      id: r.id,
      type: r.type,
      amount: parseFloat(r.amount),
      date: r.date,
      source: r.source,
      category: r.category,
      description: r.description,
      userName: r.user_name || null
    }));

    // Filter transactions for the selected period (startDate to endDate)
    const periodTx = txRows.filter(r => r.date >= startDate && r.date <= endDate);

    // Build breakdown aggregates & top records in a single pass from periodTx
    const catMap = new Map();
    const srcMap = new Map();
    let topExpense = null;
    let topIncome = null;
    const filterSourceLower = filterSource.toLowerCase();
    const filterExpenseCategoryLower = filterExpenseCategory.toLowerCase();

    for (const tx of periodTx) {
      const amt = parseFloat(tx.amount);
      if (tx.type === 'expense') {
        const cat = tx.category || 'Uncategorized';
        if (!catMap.has(cat)) catMap.set(cat, { name: cat, total: 0, count: 0 });
        const c = catMap.get(cat);
        c.total += amt;
        c.count += 1;

        const matchesCategory = !filterExpenseCategory
          || cat.trim().toLowerCase() === filterExpenseCategoryLower;
        if (matchesCategory && (!topExpense || amt > topExpense.amount)) {
          topExpense = { id: tx.id, amount: amt, label: cat, description: tx.description, date: tx.date };
        }
      } else if (tx.type === 'income') {
        const src = tx.source || 'Other';
        if (!srcMap.has(src)) srcMap.set(src, { name: src, total: 0, count: 0 });
        const s = srcMap.get(src);
        s.total += amt;
        s.count += 1;

        const matchesFilter = !filterSource || extractIncomeCategoryName(src).toLowerCase() === filterSourceLower;
        if (matchesFilter && (!topIncome || amt > topIncome.amount)) {
          topIncome = { id: tx.id, amount: amt, label: src, source: src, description: tx.description || null, date: tx.date };
        }
      }
    }

    const categoriesBreakdown = Array.from(catMap.values())
      .map(c => ({ name: c.name, total: Math.round(c.total * 100) / 100, count: c.count }))
      .sort((a, b) => b.total - a.total);

    const rawSources = Array.from(srcMap.values())
      .map(s => ({ name: s.name, total: Math.round(s.total * 100) / 100, count: s.count }));
    const allSourcesBreakdown = groupIncomeSources(rawSources);
    const sourcesBreakdown = filterSource
      ? allSourcesBreakdown.filter(s => s.name.toLowerCase() === filterSourceLower)
      : allSourcesBreakdown;

    const breakdown = {
      categories: categoriesBreakdown,
      sources: sourcesBreakdown,
      allIncomeSources: allSourcesBreakdown.map(s => s.name)
    };

    const topRecords = {
      expense: topExpense,
      income: topIncome
    };

    // Recent transactions for the selected period: sorted newest first
    const descTx = [...periodTx].sort((a, b) => {
      if (b.date !== a.date) return b.date.localeCompare(a.date);
      return b.id - a.id;
    });

    const recentTransactions = {
      income: descTx
        .filter(t => t.type === 'income' && (!filterSource || extractIncomeCategoryName(t.source).toLowerCase() === filterSourceLower))
        .slice(0, 6)
        .map(t => ({
          id: t.id,
          amount: parseFloat(t.amount),
          date: t.date,
          label: t.source,
          source: t.source,
          description: t.description || null
        })),
      expenses: descTx
        .filter(t => t.type === 'expense' && (!filterExpenseCategory || (t.category || 'Uncategorized').trim().toLowerCase() === filterExpenseCategoryLower))
        .slice(0, 6)
        .map(t => ({ id: t.id, amount: parseFloat(t.amount), date: t.date, label: t.category, description: t.description }))
    };

    // ── 4. Dynamic Insights per Tab ──
    const insights = {
      cashflow: 'No transactions recorded in this period.',
      expenses: 'No expenses recorded in this period.',
      income: 'No income recorded in this period.',
      reports: 'No transactions recorded in this period.'
    };

    if (totalIncome > 0 || totalExpenses > 0) {
      if (comparison.netBalanceChange !== null && comparison.netBalanceChange !== 0) {
        const direction = comparison.netBalanceChange > 0 ? 'improved' : 'declined';
        insights.cashflow = `Net balance ${direction} by ${Math.abs(comparison.netBalanceChange)}% compared to the previous period.`;
      } else if (netBalance >= 0) {
        insights.cashflow = `You earned ₱${totalIncome.toLocaleString()} and spent ₱${totalExpenses.toLocaleString()} this period.`;
      } else {
        insights.cashflow = `Spending exceeded income by ₱${Math.abs(netBalance).toLocaleString()} this period.`;
      }
      insights.reports = insights.cashflow;

      if (categoriesBreakdown.length > 0) {
        const topCat = categoriesBreakdown[0];
        if (comparison.expensesChange !== null && comparison.expensesChange !== 0) {
          const direction = comparison.expensesChange > 0 ? 'increased' : 'decreased';
          insights.expenses = `Expenses ${direction} by ${Math.abs(comparison.expensesChange)}% compared to the previous period.`;
        } else {
          insights.expenses = `${topCat.name} is the largest expense category at ₱${topCat.total.toLocaleString()}.`;
        }
      }

      if (sourcesBreakdown.length > 0) {
        if (filterSource) {
          const topSrc = sourcesBreakdown[0];
          insights.income = `${topSrc.name} recorded ${topSrc.count} transaction${topSrc.count === 1 ? '' : 's'} totaling ₱${topSrc.total.toLocaleString()} this period.`;
        } else if (comparison.incomeChange !== null && comparison.incomeChange !== 0) {
          const direction = comparison.incomeChange > 0 ? 'grew' : 'declined';
          insights.income = `Income ${direction} by ${Math.abs(comparison.incomeChange)}% this period.`;
        } else {
          const topSrc = sourcesBreakdown[0];
          insights.income = `${topSrc.name} is the top income source at ₱${topSrc.total.toLocaleString()}.`;
        }
      }
    }

    // ── 5. Build Unified Response ──
    const allTimeStart = (calendarActivity && calendarActivity.length > 0) ? calendarActivity[0].date : startDate;
    const allTimeEnd = (calendarActivity && calendarActivity.length > 0) ? calendarActivity[calendarActivity.length - 1].date : endDate;

    const data = {
      summary: { totalIncome, totalExpenses, netBalance, remainingBalance },
      comparison,
      chart,
      breakdown,
      selectedIncomeSource: filterSource,
      selectedExpenseCategory: filterExpenseCategory,
      topRecords,
      topRecord: tab === 'expenses' ? topExpense : (tab === 'income' ? topIncome : (topExpense || topIncome)),
      recentTransactions,
      calendarActivity,
      allTimeRange: {
        startDate: allTimeStart,
        endDate: allTimeEnd
      },
      insights,
      insight: insights[tab] || insights.cashflow
    };

    res.json({ success: true, data });
  } catch (error) {
    console.error('Analytics data error:', error);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
}

// GET /api/transactions/categories — Get unique categories (expenses by default, or income if ?type=income)
async function getCategories(req, res) {
  try {
    await incomeSchemaReady;
    if (req.query.type === 'income') {
      const [rows] = await pool.query('SELECT DISTINCT source FROM income ORDER BY source');
      return res.json({ success: true, data: rows.map(r => r.source) });
    }
    const [rows] = await pool.query(
      'SELECT DISTINCT category FROM expenses ORDER BY category'
    );
    res.json({ success: true, data: rows.map(r => r.category) });
  } catch (error) {
    console.error('Get categories error:', error);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
}

module.exports = {
  getAll,
  getOne,
  create,
  update,
  remove,
  bulkRemove,
  getStats,
  getChartData,
  getCategories,
  getAnalyticsData,
  transactionValidation
};
