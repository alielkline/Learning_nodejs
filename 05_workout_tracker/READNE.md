# Workout Tracker API (Express + Prisma 6 + PostgreSQL)

A small REST API for logging workouts, built to practise the "advanced" parts of Prisma 6: schema design, migrations, seeding, nested writes, `select`, cursor pagination, filtering, aggregation, transactions, and a production-style deploy.

Flow of every request:

```
Client (PowerShell / browser)  →  Express route  →  Prisma Client  →  PostgreSQL
Client                         ←  Express route  ←  Prisma Client  ←  PostgreSQL
```

Docs used throughout (Prisma ORM **v6**): <https://www.prisma.io/docs/orm/v6>

---

## What this project practises

| Topic | Where it shows up |
|---|---|
| Enums, composite keys, indexes, `onDelete` rules | `prisma/schema.prisma` |
| Explicit many-to-many (join table with extra data) | `WorkoutExercise` |
| Migrations (`migrate dev` vs `migrate deploy`) and seeding | `prisma/migrations`, `prisma/seed.js` |
| Nested writes (all-or-nothing create) | `POST /workouts` |
| `select` (return only chosen fields) | every endpoint |
| Cursor pagination + relation filters | `GET /workouts` |
| `aggregate` and `groupBy` | `GET /users/:id/stats` |
| Interactive transaction (`$transaction(async tx => ...)`) | `POST /exercises/:id/merge-into/:targetId` |
| Cascade delete | `DELETE /users/:id` |
| Error mapping (Prisma error codes → HTTP status) | `src/middleware.js` |
| Health check, graceful shutdown, Docker + `migrate deploy` | production section |

---

## 1. Setup

### Prerequisites

- Node.js 20 or newer (developed on Node 24)
- Docker (for PostgreSQL)
- PowerShell (the examples below are Windows PowerShell)

### Start PostgreSQL

```powershell
docker run --name pg-dev -e POSTGRES_PASSWORD=secret -p 5432:5432 -d postgres:16
```

If the container already exists, start it with `docker start pg-dev`. The `workoutdb` database itself doesn't exist yet. The first migration creates it.

### From a fresh clone

```powershell
cd 05_workout_tracker
npm install
```

Create a `.env` file (never commit it):

```
DATABASE_URL="postgresql://postgres:secret@localhost:5432/workoutdb"
```

Then:

```powershell
npx prisma migrate dev     # creates the database, applies all migrations, generates the client
npm run seed               # inserts the exercises and a demo user
npm run dev                # starts the server on http://localhost:3000
```

### Building it from scratch

```powershell
mkdir 05_workout_tracker
cd 05_workout_tracker
npm init -y
npm install express@4 @prisma/client@6
npm install -D prisma@6
```

Files are created by hand, **not** with `prisma init`. That keeps the classic Prisma 6 setup and avoids the newer generator and `prisma.config.ts` (see Troubleshooting).

`package.json` (the relevant parts):

```json
{
  "type": "module",
  "scripts": {
    "dev": "node --watch src/server.js",
    "start": "node src/server.js",
    "migrate": "prisma migrate dev",
    "migrate:deploy": "prisma migrate deploy",
    "generate": "prisma generate",
    "studio": "prisma studio",
    "seed": "prisma db seed"
  },
  "prisma": {
    "seed": "node prisma/seed.js"
  }
}
```

- `"type": "module"` makes Node treat `.js` files as ES modules (`import`/`export`, top-level `await`).
- `prisma.seed` tells `prisma db seed` which command to run. Prisma 6 may print a deprecation warning for `package.json#prisma`. That is expected and harmless here.
- `node --watch` restarts the server whenever a file changes.

`.gitignore`:

```
node_modules
.env
```

### Project layout

```
05_workout_tracker/
├── database/
│   └── db.js                 # the single shared PrismaClient
├── prisma/
│   ├── schema.prisma         # data model
│   ├── seed.js               # reference data
│   └── migrations/           # SQL history (commit this folder)
├── src/
│   ├── middleware.js         # HttpError, asyncHandler, errorHandler
│   └── server.js             # Express app and all routes
├── .env                      # DATABASE_URL (not committed)
├── Dockerfile
├── docker-compose.yml
└── package.json
```

---

## 2. The data model

`prisma/schema.prisma`:

```prisma
generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

enum MuscleGroup {
  CHEST
  BACK
  LEGS
  SHOULDERS
  ARMS
  CORE
}

model User {
  id        Int       @id @default(autoincrement())
  email     String    @unique
  name      String
  bio       String?
  createdAt DateTime  @default(now())
  workouts  Workout[]
}

model Workout {
  id          Int               @id @default(autoincrement())
  title       String
  notes       String?
  performedAt DateTime          @default(now())
  user        User              @relation(fields: [userId], references: [id], onDelete: Cascade)
  userId      Int
  entries     WorkoutExercise[]

  @@index([userId, performedAt])
}

model Exercise {
  id          Int               @id @default(autoincrement())
  name        String            @unique
  muscleGroup MuscleGroup
  entries     WorkoutExercise[]
}

model WorkoutExercise {
  workout    Workout  @relation(fields: [workoutId], references: [id], onDelete: Cascade)
  workoutId  Int
  exercise   Exercise @relation(fields: [exerciseId], references: [id], onDelete: Restrict)
  exerciseId Int
  sets       Int
  reps       Int
  weightKg   Float

  @@id([workoutId, exerciseId])
  @@index([exerciseId])
}
```

### Reading the schema

| SQL idea | Prisma schema |
|---|---|
| `id SERIAL PRIMARY KEY` | `id Int @id @default(autoincrement())` |
| `email TEXT UNIQUE NOT NULL` | `email String @unique` |
| `created_at TIMESTAMPTZ DEFAULT NOW()` | `createdAt DateTime @default(now())` |
| a nullable column | `bio String?` (fields are required unless marked `?`) |

- **Three building blocks:** `generator` (builds the JS client), `datasource` (which database, URL read from `.env`), `model` (a table).
- **Enum:** `MuscleGroup` becomes a real Postgres enum, so the database rejects invalid values.
- **Explicit many-to-many:** a workout has many exercises and an exercise appears in many workouts. The join model `WorkoutExercise` is written by hand so each link can store `sets`, `reps` and `weightKg`. An implicit many-to-many (Prisma's invisible join table) can't hold extra data and doesn't support referential actions.
- **Composite key:** `@@id([workoutId, exerciseId])` means the same exercise can't be added to the same workout twice. The generated unique selector is `workoutId_exerciseId`.
- **`onDelete` rules:**
  - `Workout → User: Cascade`. Deleting a user deletes their workouts.
  - `WorkoutExercise → Workout: Cascade`. Deleting a workout deletes its entries.
  - `WorkoutExercise → Exercise: Restrict`. An exercise that is still used can't be deleted.
  - Cascade removes the safety net of "delete the children first by hand", so use it deliberately.
- **Indexes:** Postgres indexes primary keys and unique columns automatically, but **not** foreign keys. `@@index([exerciseId])` covers lookups by exercise, and `@@index([userId, performedAt])` helps queries filtered by user.

### Migrations

```powershell
npx prisma migrate dev --name init
```

This creates the database if missing, writes SQL into `prisma/migrations/<timestamp>_init/migration.sql`, applies it, and generates the client. Open the generated SQL and read it. Commit the `migrations` folder.

Changing the schema later:

```powershell
npx prisma migrate dev --name add-user-bio
```

Add new columns as optional (`String?`) or with a default, otherwise the migration fails on tables that already have rows.

---

## 3. Core files

### `database/db.js`: one shared client

```js
import { PrismaClient } from '@prisma/client';

export const prisma = new PrismaClient({
  log: process.env.LOG_QUERIES === 'true' ? ['query', 'warn', 'error'] : ['warn', 'error'],
});
```

- Create the client **once** and import it everywhere. Each `new PrismaClient()` creates its own connection pool.
- To see the SQL behind every call while learning: `$env:LOG_QUERIES = 'true'` before `npm run dev`.

### `prisma/seed.js`: reference data

```js
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

const exercises = [
  { name: 'Bench Press', muscleGroup: 'CHEST' },
  { name: 'Barbell Row', muscleGroup: 'BACK' },
  { name: 'Squat', muscleGroup: 'LEGS' },
  { name: 'Overhead Press', muscleGroup: 'SHOULDERS' },
  { name: 'Bicep Curl', muscleGroup: 'ARMS' },
  { name: 'Plank', muscleGroup: 'CORE' },
];

async function main() {
  for (const e of exercises) {
    await prisma.exercise.upsert({
      where: { name: e.name },
      update: {},
      create: e,
    });
  }

  await prisma.user.upsert({
    where: { email: 'ali@example.com' },
    update: {},
    create: { email: 'ali@example.com', name: 'Ali' },
  });

  console.log('Seeded');
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
```

- `upsert` means "create it if it doesn't exist, otherwise leave it". It needs a **unique** field in `where`. That makes the seed safe to run repeatedly.
- In Prisma 6, `migrate reset` also runs the seed automatically.
- Scripts call `$disconnect()` so the process can exit promptly. A long-running server doesn't need to.
- In a real deployment, split reference data (exercises) from demo data (the sample user).

### `src/middleware.js`: errors in one place

```js
export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Wraps an async route so rejected promises reach Express's error handling.
export const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

// Prisma's known request errors carry a code like "P2002"
const isPrismaCodeError = (err) =>
  typeof err?.code === 'string' && /^P\d{4}$/.test(err.code);

export function errorHandler(err, req, res, next) {
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.message });
  }

  if (isPrismaCodeError(err)) {
    switch (err.code) {
      case 'P2002': // unique constraint (e.g. duplicate email)
        return res.status(409).json({ error: 'Already exists', fields: err.meta?.target });
      case 'P2003': // foreign key constraint
        return res.status(400).json({
          error: 'Foreign key constraint failed: a referenced record is missing, or other records still depend on this one',
        });
      case 'P2025': // record required by update/delete not found
        return res.status(404).json({ error: 'Record not found' });
    }
  }

  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
}
```

- `asyncHandler` replaces a `try/catch` in every route. A failure inside an async route is passed to `next(err)`.
- Express recognises an error handler by its **four parameters**, and it must be registered **last** (after all routes).
- The handler checks the error's `code` property instead of using `instanceof Prisma.PrismaClientKnownRequestError`. In one setup the `instanceof` check threw `Right-hand side of 'instanceof' is not an object`, which turned expected errors into 500s.

| Prisma code | Meaning | HTTP status |
|---|---|---|
| `P2002` | unique constraint violated (e.g. duplicate email) | 409 |
| `P2003` | foreign key constraint failed (missing parent, or dependents exist) | 400 |
| `P2025` | an update/delete targeted a record that doesn't exist | 404 |
| `P2034` | transaction write conflict or deadlock (retry the transaction) | not mapped here |

---

## 4. API reference

Start the server in one terminal (`npm run dev`) and use a **second** PowerShell window as the client.

### PowerShell helpers

`Invoke-RestMethod` throws on non-2xx responses. This helper prints the status and message instead. Functions only last for the current window, so paste it again in each new window.

```powershell
function Try-Request($method, $uri, $body) {
  try {
    Invoke-RestMethod -Method $method -Uri $uri -ContentType 'application/json' -Body $body
  } catch {
    "$($_.Exception.Response.StatusCode.value__): $($_.ErrorDetails.Message)"
  }
}
```

Tips:
- Build request bodies as hashtables and convert them: `@{ ... } | ConvertTo-Json -Depth 5`. It avoids quote-escaping trouble, and `-Depth` stops PowerShell cutting off nested objects after 2 levels.
- The backtick `` ` `` at the end of a line continues the command on the next line.
- `curl` in PowerShell is an alias for `Invoke-WebRequest`. Use `curl.exe` for the real curl.

### Endpoint overview

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | liveness and database check |
| POST | `/users` | create a user |
| DELETE | `/users/:id` | delete a user (cascades) |
| GET | `/users/:id/stats` | training summary for a user |
| GET | `/exercises` | list exercises |
| POST | `/exercises` | create an exercise |
| POST | `/exercises/:id/merge-into/:targetId` | merge a duplicate exercise (transaction) |
| POST | `/workouts` | create a workout with its entries |
| GET | `/workouts` | paginated, filterable feed |
| GET | `/workouts/:id` | one workout with its entries |

Shared pieces at the top of `src/server.js`:

```js
import express from 'express';
import { prisma } from '../database/db.js';
import { HttpError, asyncHandler, errorHandler } from './middleware.js';

const app = express();
app.use(express.json());   // parses JSON request bodies into req.body

const isPosInt = (n) => Number.isInteger(n) && n > 0;
const MUSCLE_GROUPS = ['CHEST', 'BACK', 'LEGS', 'SHOULDERS', 'ARMS', 'CORE'];

function parseDate(value, name) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) throw new HttpError(400, `${name} must be a valid date (e.g. 2026-12-09)`);
  return d;
}

// Reusable response shape for workouts
const workoutSelect = {
  id: true,
  title: true,
  notes: true,
  performedAt: true,
  user: { select: { id: true, name: true } },
  entries: {
    select: {
      sets: true,
      reps: true,
      weightKg: true,
      exercise: { select: { id: true, name: true, muscleGroup: true } },
    },
  },
};
```

- `express.json()` is middleware that runs before the routes. Without it `req.body` is `undefined`.
- Request bodies are validated by hand before touching the database, so bad input produces a clear `400` instead of a confusing database error.

### `GET /health`

```js
app.get('/health', async (req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: 'ok' });
  } catch (err) {
    console.error('Health check failed:', err.message);
    res.status(503).json({ status: 'database_unavailable' });
  }
});
```

```powershell
Invoke-RestMethod http://localhost:3000/health
```

`$queryRaw` is a tagged template: any `${value}` inside it is sent as a parameter, never pasted into the SQL, so it stays injection-safe.

### `POST /users`

```js
app.post('/users', asyncHandler(async (req, res) => {
  const { email, name } = req.body;
  if (typeof email !== 'string' || !email.includes('@')) throw new HttpError(400, 'valid email is required');
  if (typeof name !== 'string' || !name.trim()) throw new HttpError(400, 'name is required');

  const user = await prisma.user.create({
    data: { email, name: name.trim() },
    select: { id: true, email: true, name: true, createdAt: true },
  });
  res.status(201).json(user);
}));
```

```powershell
Invoke-RestMethod -Method Post -Uri http://localhost:3000/users `
  -ContentType 'application/json' `
  -Body '{"name":"Sam","email":"sam@example.com"}'
```

Responses: `201` with the user, `400` invalid input, `409` duplicate email.

### `DELETE /users/:id`

```js
app.delete('/users/:id', asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  if (!isPosInt(id)) throw new HttpError(400, 'id must be a positive integer');

  await prisma.user.delete({ where: { id } });   // missing user -> P2025 -> 404
  res.status(204).end();
}));
```

```powershell
Invoke-RestMethod -Method Delete -Uri http://localhost:3000/users/2
```

Responses: `204` no body, `404` user not found. The user's workouts and entries are removed by the database through the `Cascade` rules, and a single `DELETE FROM "User"` shows in the query log. Exercises are untouched.

### `GET /exercises` and `POST /exercises`

```js
app.get('/exercises', asyncHandler(async (req, res) => {
  const exercises = await prisma.exercise.findMany({
    select: { id: true, name: true, muscleGroup: true },
    orderBy: { name: 'asc' },
  });
  res.json(exercises);
}));

app.post('/exercises', asyncHandler(async (req, res) => {
  const { name, muscleGroup } = req.body;
  if (typeof name !== 'string' || !name.trim()) throw new HttpError(400, 'name is required');
  if (!MUSCLE_GROUPS.includes(muscleGroup)) {
    throw new HttpError(400, `muscleGroup must be one of: ${MUSCLE_GROUPS.join(', ')}`);
  }

  const exercise = await prisma.exercise.create({
    data: { name: name.trim(), muscleGroup },
    select: { id: true, name: true, muscleGroup: true },
  });
  res.status(201).json(exercise);
}));
```

```powershell
Invoke-RestMethod http://localhost:3000/exercises

Invoke-RestMethod -Method Post -Uri http://localhost:3000/exercises `
  -ContentType 'application/json' `
  -Body '{"name":"Deadlift","muscleGroup":"BACK"}'
```

Responses: `201` created, `400` invalid name or muscle group, `409` name already exists.

### `POST /workouts`: nested write

```js
app.post('/workouts', asyncHandler(async (req, res) => {
  const { userId, title, notes, entries } = req.body;

  if (!isPosInt(userId)) throw new HttpError(400, 'userId must be a positive integer');
  if (typeof title !== 'string' || !title.trim()) throw new HttpError(400, 'title is required');
  if (notes !== undefined && typeof notes !== 'string') throw new HttpError(400, 'notes must be a string');
  if (!Array.isArray(entries) || entries.length === 0) throw new HttpError(400, 'entries must be a non-empty array');
  for (const e of entries) {
    if (!isPosInt(e.exerciseId) || !isPosInt(e.sets) || !isPosInt(e.reps) || typeof e.weightKg !== 'number' || e.weightKg < 0) {
      throw new HttpError(400, 'each entry needs exerciseId, sets, reps (positive integers) and weightKg (number >= 0)');
    }
  }

  const workout = await prisma.workout.create({
    data: {
      title: title.trim(),
      notes,
      userId,
      entries: {
        create: entries.map(({ exerciseId, sets, reps, weightKg }) => ({
          exerciseId, sets, reps, weightKg,
        })),
      },
    },
    select: workoutSelect,
  });

  res.status(201).json(workout);
}));
```

```powershell
$body = @{
  userId  = 1
  title   = 'Push day'
  entries = @(
    @{ exerciseId = 1; sets = 4; reps = 8;  weightKg = 80 },
    @{ exerciseId = 4; sets = 3; reps = 10; weightKg = 40 }
  )
} | ConvertTo-Json -Depth 5

Invoke-RestMethod -Method Post -Uri http://localhost:3000/workouts -ContentType 'application/json' -Body $body |
  ConvertTo-Json -Depth 5
```

Responses: `201` with the workout, `400` invalid input **or** a non-existent `userId`/`exerciseId` (foreign key failure).

The workout and all its entries are created in **one transaction**. If one entry fails, nothing is saved. Prove it:

```powershell
# Second entry references exercise 999, which doesn't exist -> 400, and no "Bad day" workout is created
Try-Request Post http://localhost:3000/workouts '{"userId":1,"title":"Bad day","entries":[{"exerciseId":1,"sets":3,"reps":8,"weightKg":50},{"exerciseId":999,"sets":3,"reps":8,"weightKg":50}]}'
```

(A gap in workout ids afterwards is normal: failed inserts still consume a value from the id sequence.)

### `GET /workouts/:id`

```js
app.get('/workouts/:id', asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  if (!isPosInt(id)) throw new HttpError(400, 'id must be a positive integer');

  const workout = await prisma.workout.findUnique({ where: { id }, select: workoutSelect });
  if (!workout) throw new HttpError(404, 'Workout not found');

  res.json(workout);
}));
```

```powershell
Invoke-RestMethod http://localhost:3000/workouts/1 | ConvertTo-Json -Depth 5
```

Responses: `200`, `400` bad id, `404` not found.

### `GET /workouts`: feed with filters and cursor pagination

| Query parameter | Meaning | Default / limits |
|---|---|---|
| `limit` | page size | 10, max 50 |
| `cursor` | the `nextCursor` from the previous page | none (first page) |
| `userId` | only this user's workouts | none |
| `muscleGroup` | workouts with at least one exercise in this group | one of the enum values |
| `from`, `to` | date range on `performedAt` (e.g. `2026-12-09`) | none |

```js
app.get('/workouts', asyncHandler(async (req, res) => {
  const { userId, muscleGroup, from, to, cursor, limit } = req.query;

  const take = limit === undefined ? 10 : Number(limit);
  if (!Number.isInteger(take) || take < 1 || take > 50) {
    throw new HttpError(400, 'limit must be an integer between 1 and 50');
  }

  const where = {};

  if (userId !== undefined) {
    const id = Number(userId);
    if (!isPosInt(id)) throw new HttpError(400, 'userId must be a positive integer');
    where.userId = id;
  }

  if (muscleGroup !== undefined) {
    if (!MUSCLE_GROUPS.includes(muscleGroup)) {
      throw new HttpError(400, `muscleGroup must be one of: ${MUSCLE_GROUPS.join(', ')}`);
    }
    where.entries = { some: { exercise: { muscleGroup } } };   // relation filter
  }

  if (from !== undefined || to !== undefined) {
    where.performedAt = {};
    if (from !== undefined) where.performedAt.gte = parseDate(from, 'from');
    if (to !== undefined) where.performedAt.lte = parseDate(to, 'to');
  }

  let cursorId;
  if (cursor !== undefined) {
    cursorId = Number(cursor);
    if (!isPosInt(cursorId)) throw new HttpError(400, 'cursor must be a positive integer');
  }

  const rows = await prisma.workout.findMany({
    where,
    orderBy: { id: 'desc' },            // unique + sequential, newest first
    take: take + 1,                     // one extra row tells us if another page exists
    ...(cursorId && { cursor: { id: cursorId }, skip: 1 }),
    select: {
      id: true,
      title: true,
      performedAt: true,
      user: { select: { id: true, name: true } },
      _count: { select: { entries: true } },
    },
  });

  const hasMore = rows.length > take;
  const items = hasMore ? rows.slice(0, take) : rows;

  res.json({ items, nextCursor: hasMore ? items[items.length - 1].id : null });
}));
```

Walk through every page:

```powershell
$cursor = $null
do {
  $url = "http://localhost:3000/workouts?userId=1&limit=5" + $(if ($cursor) { "&cursor=$cursor" })
  $page = Invoke-RestMethod $url
  "Page: " + (($page.items | ForEach-Object { $_.id }) -join ', ') + "   nextCursor: $($page.nextCursor)"
  $cursor = $page.nextCursor
} while ($cursor)
```

Filters:

```powershell
(Invoke-RestMethod "http://localhost:3000/workouts?muscleGroup=CHEST").items | Select-Object id, title
Invoke-RestMethod "http://localhost:3000/workouts?from=2026-12-09&to=2026-12-31&limit=3" | ConvertTo-Json -Depth 5
Try-Request Get "http://localhost:3000/workouts?muscleGroup=BICEPS" $null   # 400
Try-Request Get "http://localhost:3000/workouts?limit=500" $null            # 400
```

Response shape: `{ "items": [ ... ], "nextCursor": 24 }`. `nextCursor` is `null` on the last page.

### `GET /users/:id/stats`: aggregates

```js
app.get('/users/:id/stats', asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  if (!isPosInt(id)) throw new HttpError(400, 'id must be a positive integer');

  const user = await prisma.user.findUnique({ where: { id }, select: { id: true, name: true } });
  if (!user) throw new HttpError(404, 'User not found');

  const [overall, perExercise] = await Promise.all([
    prisma.workout.aggregate({
      where: { userId: id },
      _count: { _all: true },
      _min: { performedAt: true },
      _max: { performedAt: true },
    }),
    prisma.workoutExercise.groupBy({
      by: ['exerciseId'],
      where: { workout: { userId: id } },   // filters rows BEFORE grouping
      _count: { _all: true },
      _sum: { sets: true },
      _avg: { weightKg: true },
      _max: { weightKg: true },
      orderBy: { _sum: { sets: 'desc' } },
    }),
  ]);

  // groupBy only returns exerciseId, so look up the names and merge
  const exercises = await prisma.exercise.findMany({
    where: { id: { in: perExercise.map((g) => g.exerciseId) } },
    select: { id: true, name: true, muscleGroup: true },
  });
  const byId = new Map(exercises.map((e) => [e.id, e]));

  res.json({
    user,
    workouts: overall._count._all,
    firstWorkoutAt: overall._min.performedAt,
    lastWorkoutAt: overall._max.performedAt,
    exercises: perExercise.map((g) => ({
      exercise: byId.get(g.exerciseId),
      timesLogged: g._count._all,
      totalSets: g._sum.sets,
      avgWeightKg: g._avg.weightKg,
      heaviestKg: g._max.weightKg,
    })),
  });
}));
```

```powershell
Invoke-RestMethod http://localhost:3000/users/1/stats | ConvertTo-Json -Depth 5
```

Example response (trimmed):

```json
{
  "user": { "id": 1, "name": "Ali" },
  "workouts": 24,
  "firstWorkoutAt": "2026-12-09T20:04:45.056Z",
  "lastWorkoutAt": "2026-12-12T06:32:29.251Z",
  "exercises": [
    {
      "exercise": { "id": 1, "name": "Bench Press", "muscleGroup": "CHEST" },
      "timesLogged": 5,
      "totalSets": 16,
      "avgWeightKg": 39.2,
      "heaviestKg": 80
    }
  ]
}
```

Responses: `200`, `400` bad id, `404` user not found. `avgWeightKg` is an average per logged entry, not weighted by sets.

### `POST /exercises/:id/merge-into/:targetId`: interactive transaction

Scenario: "Back Squat" was created next to "Squat". Move every logged entry to "Squat", then delete the duplicate. If anything fails, nothing changes.

```js
app.post('/exercises/:id/merge-into/:targetId', asyncHandler(async (req, res) => {
  const fromId = Number(req.params.id);
  const toId = Number(req.params.targetId);
  if (!isPosInt(fromId) || !isPosInt(toId)) throw new HttpError(400, 'ids must be positive integers');
  if (fromId === toId) throw new HttpError(400, 'cannot merge an exercise into itself');

  const result = await prisma.$transaction(async (tx) => {
    const from = await tx.exercise.findUnique({ where: { id: fromId } });
    const to = await tx.exercise.findUnique({ where: { id: toId } });
    if (!from || !to) throw new HttpError(404, 'Exercise not found');

    const entries = await tx.workoutExercise.findMany({ where: { exerciseId: fromId } });

    let moved = 0;
    let combined = 0;

    for (const entry of entries) {
      const existing = await tx.workoutExercise.findUnique({
        where: { workoutId_exerciseId: { workoutId: entry.workoutId, exerciseId: toId } },
      });

      if (existing) {
        // The workout already has the target exercise: combine, then drop the old entry
        await tx.workoutExercise.update({
          where: { workoutId_exerciseId: { workoutId: entry.workoutId, exerciseId: toId } },
          data: {
            sets: existing.sets + entry.sets,
            reps: Math.max(existing.reps, entry.reps),
            weightKg: Math.max(existing.weightKg, entry.weightKg),
          },
        });
        await tx.workoutExercise.delete({
          where: { workoutId_exerciseId: { workoutId: entry.workoutId, exerciseId: fromId } },
        });
        combined++;
      } else {
        // Otherwise re-point the entry at the target exercise
        await tx.workoutExercise.update({
          where: { workoutId_exerciseId: { workoutId: entry.workoutId, exerciseId: fromId } },
          data: { exerciseId: toId },
        });
        moved++;
      }
    }

    // onDelete: Restrict makes this fail (P2003) if any entry still points at the old exercise
    await tx.exercise.delete({ where: { id: fromId } });

    return { merged: from.name, into: to.name, moved, combined };
  }, { timeout: 10000 });

  res.json(result);
}));
```

Try it:

```powershell
# 1. Create the duplicate
$dup = Invoke-RestMethod -Method Post -Uri http://localhost:3000/exercises -ContentType 'application/json' -Body '{"name":"Back Squat","muscleGroup":"LEGS"}'

# 2. A workout using only the duplicate (the "moved" path)
$b = @{ userId = 1; title = 'Leg day A'; entries = @( @{ exerciseId = $dup.id; sets = 5; reps = 5; weightKg = 100 } ) } | ConvertTo-Json -Depth 5
Invoke-RestMethod -Method Post -Uri http://localhost:3000/workouts -ContentType 'application/json' -Body $b | Out-Null

# 3. A workout using BOTH Squat (id 3) and the duplicate (the "combined" path)
$b = @{ userId = 1; title = 'Leg day B'; entries = @(
  @{ exerciseId = 3;         sets = 3; reps = 8;  weightKg = 90 },
  @{ exerciseId = $dup.id;   sets = 2; reps = 10; weightKg = 60 }
) } | ConvertTo-Json -Depth 5
Invoke-RestMethod -Method Post -Uri http://localhost:3000/workouts -ContentType 'application/json' -Body $b | Out-Null

# 4. Unknown target -> 404, nothing changes
Try-Request Post "http://localhost:3000/exercises/$($dup.id)/merge-into/999" $null

# 5. The real merge
Invoke-RestMethod -Method Post -Uri "http://localhost:3000/exercises/$($dup.id)/merge-into/3"
```

Expected result of step 5: `{ "merged": "Back Squat", "into": "Squat", "moved": 1, "combined": 1 }`. "Leg day B" then has one Squat entry with `sets: 5`, `reps: 10`, `weightKg: 90`.

**See the rollback:** temporarily add `throw new Error('boom');` just before `await tx.exercise.delete(...)`. Run the merge. It returns a 500, yet the duplicate exercise and its entries are all still there, because the whole transaction was rolled back. Remove the `throw` afterwards.

Responses: `200` with a summary, `400` bad ids or a conflicting concurrent change, `404` exercise not found.

(The combining rule, summing sets and keeping the larger reps and weight, is an arbitrary product decision made for the example.)

### The end of `server.js`

The error handler is registered after all routes, followed by the listener and shutdown handling:

```js
app.use(errorHandler);

const PORT = process.env.PORT ?? 3000;
const server = app.listen(PORT, () => console.log(`Listening on http://localhost:${PORT}`));

function shutdown(signal) {
  console.log(`${signal} received: no longer accepting requests`);
  server.close(async () => {          // waits for in-flight requests to finish
    await prisma.$disconnect();
    console.log('Database connections closed');
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000).unref();   // don't hang forever
}

process.on('SIGTERM', () => shutdown('SIGTERM'));   // sent by Docker and most hosts
process.on('SIGINT', () => shutdown('SIGINT'));     // Ctrl+C
```

### Error responses at a glance

| Status | When |
|---|---|
| `400` | invalid input, bad query parameter, or a foreign key failure (`P2003`) |
| `404` | record not found (`HttpError(404)` or `P2025`) |
| `409` | unique constraint violated (`P2002`) |
| `500` | anything unexpected (details are logged on the server, never sent to the client) |
| `503` | `/health` could not reach the database |

---

## 5. Concepts in short

### Nested writes vs `select` vs `include`

- A **nested write** (`entries: { create: [...] }`) creates related records in the same call, inside one transaction. If any part fails, everything rolls back.
- **`select`** lists exactly which fields to return, including fields of related models. It keeps responses small and prevents leaking fields you add later (for example a password hash). Use `select` **or** `include` at one level, not both.
- Avoid the "N+1" pattern (looping over rows and running one query each). `select`/`include` fetch related data in a fixed number of queries.

### Cursor pagination

- **Offset** (`skip`/`take`) lets you jump to any page, but the database still walks past every skipped row, so deep pages get slow.
- **Cursor** pagination continues from a known row, so there is no `OFFSET`. It suits feeds ("load more").
- Rules used here: sort by a **unique, sequential** column (`id`); fetch `take + 1` rows to learn whether another page exists without a separate count query; use `skip: 1` so the cursor row isn't returned twice.
- The feed sorts by `id`, which matches creation order because `performedAt` is never set manually. If you later allow backdated workouts, switch to a cursor over `(performedAt, id)`.

### Aggregation

- `aggregate` computes summaries over a whole set of rows (`_count`, `_min`, `_max`, `_avg`, `_sum`).
- `groupBy` computes them per group. `where` filters rows **before** grouping; `having` filters whole groups by an aggregate (for example "only exercises logged at least 5 times").
- `groupBy` can only group by the model's **own scalar fields**, which is why the stats route groups by `exerciseId` and then looks up the names in one extra query.
- Aggregates can't compute across columns of one row. Total volume (sets × reps × weight) needs a JS reduce or `$queryRaw`.
- With `skip`/`take` in a `groupBy`, an `orderBy` is required.

### Choosing a transaction technique

| Situation | Technique | In this project |
|---|---|---|
| Dependent writes (later writes need IDs from earlier ones) | nested writes | `POST /workouts` |
| Independent writes that must succeed or fail together | `$transaction([...])` or bulk operations (`createMany`, `updateMany`, `deleteMany`) | not needed here |
| Your own logic must run **between** database calls | interactive transaction | the exercise merge |

Rules for interactive transactions (`prisma.$transaction(async (tx) => { ... })`):

- **Use `tx`, not `prisma`, inside the callback.** A call on `prisma` runs outside the transaction and won't be rolled back.
- **Throwing rolls everything back.** Finishing normally commits.
- **Keep them short.** No network calls or slow queries inside. Defaults: `maxWait` 2 s (time to acquire a transaction), `timeout` 5 s (time before it's cancelled).
- **Isolation:** Postgres defaults to `ReadCommitted`. When concurrent transactions could conflict, set `isolationLevel: Prisma.TransactionIsolationLevel.Serializable` and retry on error `P2034`.
- `Promise.all` inside a transaction doesn't run in parallel (one transaction = one connection = one query at a time), so use plain sequential `await`.
- Here, the `Restrict` rule on `WorkoutExercise → Exercise` is a safety net: if another request logs the old exercise mid-merge, the final delete fails and the merge rolls back.

### Raw SQL

`prisma.$queryRaw\`SELECT 1\`` is the escape hatch for SQL Prisma can't express. Always use the tagged-template form so values stay parameters. Never build the SQL string by concatenation.

---

## 6. Production readiness

### `migrate dev` vs `migrate deploy`

| | `migrate dev` | `migrate deploy` |
|---|---|---|
| Use in | development only | production and test environments |
| Creates new migration files | yes | no |
| Needs a shadow database | yes | no |
| May reset data (with a prompt) | yes | no |
| Generates Prisma Client | yes | **no** (run `prisma generate` in your build) |
| Detects drift | yes | **no** |

Rules:

- **Commit `prisma/migrations`.** It is the history production replays.
- **Never edit a migration that has already been applied elsewhere.** `migrate deploy` warns if you do.
- **Run `migrate deploy` from CI/CD**, not from a laptop against a production database. Migrate uses advisory locking (10 s timeout) so two runs can't collide. If yours times out, run it again.
- **Never use `migrate dev` or `migrate reset` on real data.**
- **Renames are a data-loss trap.** Prisma's default for a renamed field is drop-and-add. Use `npx prisma migrate dev --create-only`, then edit the SQL, for example:
  ```sql
  ALTER TABLE "Workout" RENAME COLUMN "notes" TO "description";
  ```
- New required columns on tables that already have rows need a default (or add them as optional first).

### Connections

- Keep **one** `PrismaClient` for the whole app (`database/db.js`).
- Default pool size for one app instance: `num_physical_cpus * 2 + 1`.
- With several instances, divide the budget: if the calculated pool is 10 and you run 2 instances, set `connection_limit` to at most 5 each, on the connection string: `...workoutdb?connection_limit=5`.
- More connections cost database RAM. Raising the limit without scaling resources can hurt performance.
- A server doesn't need an explicit `$disconnect()` (Prisma connects on the first query and disconnects when the process ends). We still call it during graceful shutdown so connections close promptly after in-flight requests finish.

### Run it like production with Docker

`.dockerignore`:

```
node_modules
.env
.git
```

`Dockerfile`:

```dockerfile
FROM node:22-bookworm-slim
RUN apt-get update -y && apt-get install -y openssl && rm -rf /var/lib/apt/lists/*
WORKDIR /app

COPY package*.json ./
COPY prisma ./prisma
RUN npm ci
RUN npx prisma generate

COPY src ./src
COPY database ./database

ENV NODE_ENV=production
EXPOSE 3000

# exec makes node PID 1 so it receives SIGTERM and our shutdown handler runs
CMD ["sh", "-c", "npx prisma migrate deploy && exec node src/server.js"]
```

- OpenSSL is installed because Prisma's engine needs it and the slim image lacks it.
- `npx prisma generate` is explicit because `migrate deploy` doesn't generate the client.
- Without `exec`, the shell stays PID 1 and doesn't forward `SIGTERM`, so graceful shutdown would never run.
- Running migrations at container start is fine for one instance. With several instances, run `migrate deploy` as a separate pipeline step before starting the new version.
- `npm ci` installs the Prisma CLI because `migrate deploy` needs it at run time. If you trim the image later, move `prisma` to `dependencies` or migrate in CI.

`docker-compose.yml`:

```yaml
services:
  db:
    image: postgres:16
    environment:
      POSTGRES_PASSWORD: secret
      POSTGRES_DB: workoutdb
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U postgres -d workoutdb"]
      interval: 3s
      timeout: 3s
      retries: 10
    volumes:
      - pgdata:/var/lib/postgresql/data

  api:
    build: .
    environment:
      DATABASE_URL: postgresql://postgres:secret@db:5432/workoutdb?connection_limit=5
    ports:
      - "3001:3000"
    depends_on:
      db:
        condition: service_healthy

volumes:
  pgdata:
```

- Containers reach each other by **service name** (`db`), not `localhost`.
- The API is published on `3001` and the database isn't published at all, so there is no clash with the dev server (3000) or a local Postgres (5432).
- The `healthcheck` plus `depends_on` stops the API starting before Postgres is ready.

```powershell
docker compose up --build

# in a second window
Invoke-RestMethod http://localhost:3001/health
docker compose exec api npx prisma db seed
Invoke-RestMethod http://localhost:3001/exercises

# verify graceful shutdown
docker compose stop api
docker compose logs api --tail 5      # shows "SIGTERM received" and "Database connections closed"

docker compose down                   # add -v to also delete the database volume
```
---

## 6. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `await is only valid in async functions and the top level bodies of modules`, or `Failed to load the ES module` | Node is treating the file as CommonJS. Add `"type": "module"` to the `package.json` **nearest** to the file. |
| `ERR_MODULE_NOT_FOUND` on a relative import | ES modules need the file extension: `'./db.js'`, not `'./db'`. |
| `prisma : The term 'prisma' is not recognized` | The CLI lives in `node_modules`, not on PATH. Use `npx prisma ...` or `npm run <script>`. |
| `npm error ENOENT ... package.json` | You're in the wrong folder. `cd 05_workout_tracker` first. |
| `@prisma/client did not initialize yet. Please run "prisma generate"` | The client was generated somewhere else, usually into `generated/prisma` by the newer generator or `prisma.config.ts` (the output says `Loaded Prisma config from prisma.config.ts`). Delete `prisma.config.ts` and the `generated` folder, set `provider = "prisma-client-js"` with no `output` line, then run `npx prisma generate`. |
| `An output path is required for the prisma-client generator` | The generator provider is `prisma-client` (newer). Change it to `prisma-client-js`. |
| `Environment variable not found: DATABASE_URL` | `.env` must be in the project root, and no `prisma.config.ts` may exist (its presence makes Prisma skip loading `.env`). |
| `Can't reach database server` / `ECONNREFUSED` | Postgres isn't running (`docker ps`, then `docker start pg-dev`), or the host/port in `DATABASE_URL` is wrong. |
| `migrate dev` asks to reset the database | The history and the database disagree (a modified or missing migration, or manual changes). Fine in development, never in production. |
| `Cannot GET /workout/1` | The routes are plural: `/workouts/1`. |
| `Try-Request : The term 'Try-Request' is not recognized` | Functions only live in the PowerShell window where you defined them. Paste the helper again. |
| `Right-hand side of 'instanceof' is not an object` | The error handler uses `instanceof Prisma.PrismaClientKnownRequestError`. Check `err.code` instead, as `src/middleware.js` does. |
| A request returns `500 Internal server error` | The real error is printed in the **server** terminal. |
| `EADDRINUSE` on port 3000 | An old server is still running. Stop it with Ctrl+C or pick another `PORT`. |
| `update`/`findUnique` validation error about `where` | These need a **unique** field (`id`, `email`, `workoutId_exerciseId`). For other filters use `updateMany` / `findFirst` / `findMany`. |
| Docker: app ignores `docker compose stop` and takes ~10 s | `node` isn't PID 1. Keep `exec` in the Dockerfile `CMD`. |
| `prisma.<model>` is undefined | The property name comes from the **model name** (`model Exercise` → `prisma.exercise`). If you used `@@map` or different names, adjust. |

---

## 8. Reference links (Prisma ORM v6)

- Schema relations and referential actions: <https://www.prisma.io/docs/orm/v6/prisma-schema/data-model/relations/referential-actions>
- Many-to-many relations: <https://www.prisma.io/docs/orm/v6/prisma-schema/data-model/relations/many-to-many-relations>
- Seeding: <https://www.prisma.io/docs/orm/v6/prisma-migrate/workflows/seeding>
- Development and production migrations: <https://www.prisma.io/docs/orm/v6/prisma-migrate/workflows/development-and-production>
- Pagination: <https://www.prisma.io/docs/orm/v6/prisma-client/queries/pagination>
- Aggregation, grouping, summarizing: <https://www.prisma.io/docs/orm/v6/prisma-client/queries/aggregation-grouping-summarizing>
- Transactions and batch queries: <https://www.prisma.io/docs/orm/v6/prisma-client/queries/transactions>
- Database connections: <https://www.prisma.io/docs/orm/v6/prisma-client/setup-and-configuration/databases-connections>
- Connection management: <https://www.prisma.io/docs/orm/v6/prisma-client/setup-and-configuration/databases-connections/connection-management>