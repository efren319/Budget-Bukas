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
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 15000
});

// Save the original query method to avoid infinite recursion
const originalQuery = pool.query.bind(pool);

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
    const res = await originalQuery(finalSql, params);
    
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

// Handle getting connection exactly like mysql2 does `const conn = await pool.getConnection();`
const ORIGINAL_CLIENT_QUERY = Symbol('originalClientQuery');

pool.getConnection = async () => {
  const client = await pool.connect();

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
      console.error(`❌ DB Client Error [${finalSql}]:`, err.message);
      throw err;
    }
  };
  client.query = client.execute;

  // Emulate mysql2 transaction methods
  client.beginTransaction = async () => await originalClientQuery('BEGIN');
  client.commit = async () => await originalClientQuery('COMMIT');
  client.rollback = async () => await originalClientQuery('ROLLBACK');

  // Restore vanilla client.query and release reference when returning client to pg-pool
  client.release = (...args) => {
    client.query = originalClientQuery;
    client.release = checkoutRelease;
    return checkoutRelease(...args);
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
