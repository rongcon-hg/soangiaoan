const { Pool } = require('pg');

const connectionString = process.env.DATABASE_URL || process.env.POSTGRES_URL || '';
const isLocalDb = /@(localhost|127\.0\.0\.1|::1)(:|\/|$)/i.test(connectionString);
const sslConfig = process.env.DATABASE_SSL === 'true'
    ? { rejectUnauthorized: false }
    : (process.env.DATABASE_SSL === 'false' || isLocalDb ? false : { rejectUnauthorized: false });

const pool = new Pool({
    connectionString,
    ssl: sslConfig,
    max: parseInt(process.env.PG_POOL_MAX, 10) || (process.env.VERCEL ? 5 : 20),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
    statement_timeout: 30000
});

pool.on('error', (err) => {
    console.error('Unexpected error on idle PostgreSQL client:', err.message);
});

module.exports = pool;
