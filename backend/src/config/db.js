// ============================================
// Database Configuration
// PostgreSQL (Neon) Pool with MySQL2 Syntax Wrapper
// ============================================
const { Pool, types } = require('pg');

// Keep PostgreSQL DATE (OID 1082) as exact YYYY-MM-DD string to prevent timezone offset shifts
types.setTypeParser(1082, (val) => val);

if (!process.env.DATABASE_URL) {
  console.error('❌ ERROR: DATABASE_URL is not set in environment variables! Check your Render dashboard.');
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL && (process.env.DATABASE_URL.includes('localhost') || process.env.DATABASE_URL.includes('127.0.0.1')) ? false : { rejectUnauthorized: false },
  max: 10,
  idleTimeoutMillis: 4000,
  connectionTimeoutMillis: 25000,
  keepAlive: true,
  keepAliveInitialDelayMillis: 2500,
});

if (!pool.__errorHandlerAttached) {
  pool.__errorHandlerAttached = true;
  pool.on('error', (err) => {
    console.warn('[DB] Idle pool client recycled:', err.message);
  });
}

// Save the original query method to avoid infinite recursion
const originalQuery = pool.query.bind(pool);
const TRANSIENT_DB_ERROR_CODES = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE',
  '08000', '08001', '08003', '08006', '57P01', '57P02', '57P03',
]);

function isTransientConnectionError(error) {
  const transientRe = /connection terminated unexpectedly|connection terminated due to connection timeout|server closed the connection unexpectedly|timeout exceeded when trying to connect/i;
  return (
    TRANSIENT_DB_ERROR_CODES.has(error?.code) ||
    TRANSIENT_DB_ERROR_CODES.has(error?.cause?.code) ||
    transientRe.test(error?.message || '') ||
    transientRe.test(error?.cause?.message || '')
  );
}

async function runReadQueryWithRetry(sql, params) {
  try {
    return await originalQuery(sql, params);
  } catch (error) {
    // Retry only idempotent SELECTs; never replay a write whose commit status is unknown.
    if (!/^\s*SELECT\b/i.test(sql) || !isTransientConnectionError(error)) throw error;
    await new Promise((resolve) => setTimeout(resolve, 200));
    return originalQuery(sql, params);
  }
}

// Create a seamless wrapper
pool.execute = async function(sql, params = []) {
  // Convert MySQL '?' to Postgres '$1', '$2', ...
  let i = 1;
  const pgSql = sql.replace(/\?/g, () => `$${i++}`);

  // Trace the mapping for Render logs (Disabled for cleaner terminal)
  // console.log(`📡 DB Query: ${pgSql.substring(0, 100)}...`);

  // Auto-inject RETURNING id if it's an INSERT 
  const isInsert = pgSql.trim().toUpperCase().startsWith('INSERT');
  const finalSql = (isInsert && !pgSql.toUpperCase().includes('RETURNING')) 
    ? `${pgSql} RETURNING id` 
    : pgSql;

  try {
    const res = await runReadQueryWithRetry(finalSql, params);
    
    if (isInsert) {
      return [{
         insertId: res.rows && res.rows.length > 0 ? res.rows[0].id : null,
         affectedRows: res.rowCount
      }];
    }

    const isUpdate = pgSql.trim().toUpperCase().startsWith('UPDATE') || pgSql.trim().toUpperCase().startsWith('DELETE');
    if (isUpdate) {
      return [{
         affectedRows: res.rowCount,
         changedRows: res.rowCount
      }];
    }

    return [res.rows, res.fields];
  } catch (err) {
    console.error(`❌ DB Error on query [${finalSql}]:`, err.message);
    throw err;
  }
};

// Map query safely
pool.query = pool.execute;

pool.isTransientConnectionError = isTransientConnectionError;

// Handle getting connection exactly like mysql2 does `const conn = await pool.getConnection();`
const ORIGINAL_CLIENT_QUERY = Symbol('originalClientQuery');

pool.getConnection = async () => {
  const client = await pool.connect();
  client.__connectionError = null;
  if (!client.__checkedOutErrHandler) {
    client.__checkedOutErrHandler = (err) => {
      client.__connectionError = err;
      console.warn('[DB] Checked-out client warning:', err.message);
    };
    client.on('error', client.__checkedOutErrHandler);
  }

  // Preserve the native pg.Client.query method (pg-pool overwrites client.release on each checkout)
  const originalClientQuery = client[ORIGINAL_CLIENT_QUERY] || client.query.bind(client);
  client[ORIGINAL_CLIENT_QUERY] = originalClientQuery;
  const checkoutRelease = client.release;

  // Bind mysql2-style wrapper while preserving native pg calls from pg-pool internals
  client.execute = async function(sql, params = []) {
    if (typeof sql !== 'string' || typeof params === 'function' || typeof arguments[2] === 'function') {
      return originalClientQuery.apply(client, arguments);
    }

    let i = 1;
    const pgSql = sql.replace(/\?/g, () => `$${i++}`);
    const isInsert = pgSql.trim().toUpperCase().startsWith('INSERT');
    const finalSql = (isInsert && !pgSql.toUpperCase().includes('RETURNING'))
      ? `${pgSql} RETURNING id`
      : pgSql;

    try {
      const res = await originalClientQuery(finalSql, params);
      if (isInsert) {
        return [{ insertId: res.rows && res.rows.length > 0 ? res.rows[0].id : null, affectedRows: res.rowCount }];
      }
      const isUpdate = pgSql.trim().toUpperCase().startsWith('UPDATE') || pgSql.trim().toUpperCase().startsWith('DELETE');
      if (isUpdate) {
        return [{ affectedRows: res.rowCount, changedRows: res.rowCount }];
      }
      return [res.rows, res.fields];
    } catch (err) {
      if (isTransientConnectionError(err)) {
        client.__connectionError = err;
      }
      console.error(`❌ DB Client Error [${finalSql}]:`, err.message);
      throw err;
    }
  };
  client.query = client.execute;

  // Emulate mysql2 transaction methods
  client.beginTransaction = async () => await originalClientQuery('BEGIN');
  client.commit = async () => await originalClientQuery('COMMIT');
  client.rollback = async () => {
    if (client.__connectionError || client._ending || client._queryable === false) return;
    try {
      await originalClientQuery('ROLLBACK');
    } catch {
      // Ignore rollback failures on already-severed sockets; server auto-aborts uncommitted tx
    }
  };

  // Restore vanilla client.query and discard dead connections so pg-pool never recycles broken sockets
  client.release = (releaseErr) => {
    client.query = originalClientQuery;
    client.release = checkoutRelease;
    return checkoutRelease(releaseErr || client.__connectionError || undefined);
  };

  return client;
};

// Test connection on startup
async function testConnection() {
  try {
    const connection = await pool.getConnection();
    console.log('✅ PostgreSQL (Neon) connected and abstracting seamlessly!');
    connection.release();
  } catch (error) {
    console.error('❌ PostgreSQL connection failed:', error.message);
    console.error('Make sure DATABASE_URL is configured tightly inside .env.');
  }
}

testConnection();

module.exports = pool;
