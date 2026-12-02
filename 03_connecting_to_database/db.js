// db.js

// Creates a pool of connections with the database and exports it

import 'dotenv/config';
import pg from 'pg';

const pool = new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    max: 10,
    idleTimeoutMillis: 30000
});

pool.on('error', (err) => {
    console.log('Unexpected idle client error', err);
});

export const query = (text, param) => pool.query(text, param);
export default pool;