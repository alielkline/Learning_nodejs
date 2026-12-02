# Connecting Node.js to PostgreSQL (with Express)

Notes on what I learned while building this folder. Flow of the whole app:

```
Client (PowerShell / browser)  →  Express route  →  users.js function  →  Postgres
Client                         ←  Express route  ←  users.js function  ←  Postgres
```

Restaurant analogy: **Postgres** = the kitchen, **`pg`** = the waiter between Node and the kitchen, **SQL** = the language orders are written in, **Express** = the front door that receives requests from outside.

---

## 1. CommonJS vs ES modules

Both solve the same problem: splitting code across files and sharing things between them.

| | CommonJS | ES modules |
|---|---|---|
| Import | `const fs = require('fs')` | `import fs from 'fs'` |
| Export | `module.exports = { foo }` | `export const foo = ...` |
| Loading | `require()` runs when reached (can be inside `if`/functions) | `import` is read before code runs, top level only |
| Top-level `await` | No | Yes |
| File extension in path | Optional (`'./db'`) | Required (`'./db.js'`) |
| `__dirname` | Available | Not available |

### `"type": "module"`

A setting in `package.json` that tells Node to treat every `.js` file in that folder (and subfolders) as an **ES module**.

How Node decides, in order:
1. `.mjs` is always ESM, `.cjs` is always CommonJS.
2. For `.js`: look at the **nearest** `package.json`. `"type": "module"` → ESM. Missing or `"commonjs"` → CommonJS.

The error I hit (`await is only valid in async functions and the top level bodies of modules`) happened because the `"type"` field was missing, so Node parsed my ESM code as CommonJS. Fix: add `"type": "module"` to the `package.json` in the same folder as `init.js`.

### Named vs default exports

```js
// db.js
export const query = (text, params) => pool.query(text, params);  // named
export default pool;                                                // default
```

```js
import { query } from './db.js';      // named: braces, exact name required
import pool from './db.js';           // default: no braces, any name works
import pool, { query } from './db.js'; // both in one line
```

- **Named exports:** a file can have many. Import with braces and the exact name (`as` to rename).
- **Default export:** only one per file. No braces, you choose the name.
- `import pg from 'pg'` has no braces because `pg` is a CommonJS package and Node exposes its `module.exports` as the default export. `import { Pool } from 'pg'` usually works too.

Rule of thumb: braces = picking a named thing; no braces = the file's one main thing.

---

## 2. Setting up Postgres and the project

### Start Postgres with Docker

```bash
docker run --name pg-dev -e POSTGRES_PASSWORD=secret -e POSTGRES_DB=appdb -p 5432:5432 -d postgres:16
```

- `POSTGRES_PASSWORD=secret`: password for the default `postgres` user
- `POSTGRES_DB=appdb`: creates an empty database called `appdb`
- `-p 5432:5432`: makes it reachable from my computer on port 5432

### Install packages

```bash
npm install pg dotenv express
```

- `pg`: the driver that talks to Postgres
- `dotenv`: loads `.env` into `process.env` so secrets stay out of code
- `express`: the web server framework

### `.env` (add to `.gitignore`)

```
DATABASE_URL=postgres://postgres:secret@localhost:5432/appdb
```

The connection string breaks down as:

```
postgres://  postgres  :  secret  @  localhost  :  5432  /  appdb
 protocol     username    password    host         port     database
```

Every part must match what Docker was started with.

---

## 3. The code, file by file

### `db.js`: the connection pool

```js
import 'dotenv/config';
import pg from 'pg';

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 10,
  idleTimeoutMillis: 30000,
});

export const query = (text, params) => pool.query(text, params);
export default pool;
```

- **Why a pool?** Opening a DB connection is slow. A pool opens a few once, and code borrows and returns them.
- **Why its own file?** Create the pool **once** and import it everywhere. One pool per app.

### `init.js`: create the table

```js
import { query } from './db.js';

await query(`
  CREATE TABLE IF NOT EXISTS users (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT UNIQUE NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW()
  )
`);

console.log('Table ready');
process.exit(0);
```

- `SERIAL PRIMARY KEY`: auto-incrementing unique id
- `NOT NULL`: can't be empty
- `UNIQUE`: no two rows can share this value
- `DEFAULT NOW()`: fills in the current time
- `IF NOT EXISTS`: safe to run twice
- Run once with `node init.js`.

### `users.js`: CRUD functions

```js
import { query } from './db.js';

export async function createUser(name, email) {
  const { rows } = await query(
    'INSERT INTO users (name, email) VALUES ($1, $2) RETURNING *',
    [name, email]
  );
  return rows[0];
}

export async function getUsers() {
  const { rows } = await query('SELECT * FROM users ORDER BY id');
  return rows;
}

export async function getUserById(id) {
  const { rows } = await query('SELECT * FROM users WHERE id = $1', [id]);
  return rows[0] ?? null;
}

export async function updateUser(id, name) {
  const { rows } = await query(
    'UPDATE users SET name = $1 WHERE id = $2 RETURNING *',
    [name, id]
  );
  return rows[0] ?? null;
}

export async function deleteUser(id) {
  const { rowCount } = await query('DELETE FROM users WHERE id = $1', [id]);
  return rowCount > 0;
}
```

Key ideas:
- **`$1, $2` placeholders (parameterized queries):** SQL and values are sent separately, so values are only ever data, never commands. This prevents **SQL injection**. Never build SQL with string interpolation.
- **`RETURNING *`:** makes INSERT/UPDATE send back the affected row (with generated `id`, `created_at`).
- **`{ rows }`:** `query()` returns `{ rows, rowCount, fields }`. `rows` is an array of result objects; `rowCount` is the number of affected rows.

### `index.js`: quick script to try the functions

```js
import { createUser, getUsers, updateUser, deleteUser } from './users.js';
import pool from './db.js';

const u = await createUser('Ali', 'ali@example.com');
console.log('Created:', u);
console.log('All:', await getUsers());
console.log('Updated:', await updateUser(u.id, 'Ali H.'));
console.log('Deleted:', await deleteUser(u.id));

await pool.end();
```

`pool.end()` closes the connections. Open connections keep Node alive, so without it a script never exits. (Don't call it in a web server, which runs continuously.)

### Transactions

For multi-step changes that must all succeed or all fail, use one dedicated connection:

```js
const client = await pool.connect();
try {
  await client.query('BEGIN');
  // ...several queries on the same client...
  await client.query('COMMIT');
} catch (err) {
  await client.query('ROLLBACK');
  throw err;
} finally {
  client.release(); // always give it back, or the pool hangs
}
```

Use `pool.query()` for single statements, `pool.connect()` only for transactions.

---

## 4. The Express server (`server.js`)

```js
import express from 'express';
import { getUsers, createUser } from './users.js';

const app = express();
app.use(express.json());

app.get('/users', async (req, res, next) => {
  try {
    res.json(await getUsers());
  } catch (err) {
    next(err);
  }
});

app.post('/users', async (req, res, next) => {
  try {
    const { name, email } = req.body;
    res.status(201).json(await createUser(name, email));
  } catch (err) {
    if (err.code === '23505') {   // unique_violation
      return res.status(409).json({ error: 'Email already exists' });
    }
    next(err);
  }
});

app.listen(3000);
```

What each piece does:

| Piece | Purpose |
|---|---|
| `app.use(express.json())` | Middleware: parses incoming JSON into `req.body` |
| `app.get(path, handler)` | Handles requests that **read** data |
| `app.post(path, handler)` | Handles requests that **create** data |
| `req` / `res` / `next` | The request, the response tool, and "pass control/error onward" |
| `async` / `await` | Wait for the database before responding |
| `try/catch` + `next(err)` | Express 4 doesn't catch async errors; without this requests can hang |
| `res.status(201).json(...)` | Send a result with the right status code |
| `app.listen(3000)` | Actually starts the server (and keeps the process alive) |

- **Middleware** = code that runs on every request *before* the route handlers.
- **Status codes:** `200` OK (default), `201` Created, `409` Conflict, `500` server error.
- **Postgres error codes** (`err.code`): `23505` unique violation, `23503` foreign key violation, `23502` not-null violation.
- Routes contain no SQL; they call `users.js`. Web layer and database layer each do one job.

### `express.json()` vs `bodyParser`

- Express 4.0 (2014) removed body parsing into the separate `body-parser` package.
- Express 4.16 (2017) added it back: `express.json()` is the same code as `bodyParser.json()`, re-exported. No extra dependency needed.
- `express.json()`: JSON bodies (fetch, Axios, Postman, mobile apps).
- `express.urlencoded({ extended: true })`: HTML form bodies (`name=Ali&email=a@b.com`). Only add if accepting form posts.
- `express.text()` and `express.raw()` also exist (`raw` is needed for things like verifying Stripe webhook signatures).

---

## 5. Interacting with the app from a second PowerShell window

The server occupies the first terminal (`node server.js` keeps running), so open a **second** PowerShell window to act as the client.

**Prerequisites:** Docker container running (`docker ps` shows `pg-dev`), table created (`node init.js` once), server running (`node server.js`).

### Create a user (POST)

```powershell
Invoke-RestMethod -Method Post -Uri http://localhost:3000/users `
  -ContentType 'application/json' `
  -Body '{"name":"Ali","email":"ali@example.com"}'
```

- `-Method Post` sets the HTTP method.
- `-ContentType 'application/json'` tells the server the body is JSON, which is what `express.json()` looks for. Without it, `req.body` is empty.
- The backtick `` ` `` at the end of a line continues the command on the next line (PowerShell's line continuation).

### List users (GET)

```powershell
Invoke-RestMethod -Uri http://localhost:3000/users
```

GET is the default method. You can also open `http://localhost:3000/users` in a browser.

### See the duplicate-email error (409)

Run the same POST again. `Invoke-RestMethod` throws an error on non-2xx responses, so to see the status code and message:

```powershell
try {
  Invoke-RestMethod -Method Post -Uri http://localhost:3000/users `
    -ContentType 'application/json' `
    -Body '{"name":"Ali","email":"ali@example.com"}'
} catch {
  $_.Exception.Response.StatusCode.value__   # 409
  $_.ErrorDetails.Message                    # {"error":"Email already exists"}
}
```

### Using `curl.exe` instead

In PowerShell, plain `curl` is an alias for `Invoke-WebRequest`, so call `curl.exe` explicitly. Quoting JSON is awkward in PowerShell, so escape the inner quotes:

```powershell
curl.exe -X POST http://localhost:3000/users `
  -H "Content-Type: application/json" `
  -d '{\"name\":\"Ali\",\"email\":\"ali2@example.com\"}'

curl.exe http://localhost:3000/users
```

### Check the data directly in Postgres

```powershell
docker exec -it pg-dev psql -U postgres -d appdb -c "SELECT * FROM users;"
```

This bypasses Node entirely and confirms what is actually stored.

### Troubleshooting

| Symptom | Likely cause |
|---|---|
| `ECONNREFUSED` | Docker container isn't running, or wrong host/port in `DATABASE_URL` |
| `password authentication failed` | `DATABASE_URL` password doesn't match `POSTGRES_PASSWORD` |
| `relation "users" does not exist` | Forgot to run `node init.js` |
| `req.body` is `undefined` / empty | Missing `app.use(express.json())` or missing `Content-Type: application/json` |
| Request hangs forever | Missing `try/catch`/`next(err)` in an async route |
| `EADDRINUSE` on port 3000 | An old `node server.js` is still running; stop it with Ctrl+C |

---

## 6. Good habits

- Never interpolate user input into SQL; always use `$1, $2, ...`.
- One pool per app, created once and imported everywhere.
- Always `client.release()` after `pool.connect()`.
- Keep `.env` out of git.