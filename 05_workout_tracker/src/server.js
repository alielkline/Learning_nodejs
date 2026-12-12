import express from 'express';
import { prisma } from '../database/db.js';
import { HttpError, asyncHandler, errorHandler } from './middleware.js';

const app = express();
app.use(express.json());

const isPosInt = (n) => Number.isInteger(n) && n > 0;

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

// Create a user
app.post('/users', asyncHandler(async (req, res) => {
    const {email, name} = req.body;
    if (typeof email !== 'string' || !email.includes('@')) throw new HttpError(400, 'valid email is required');
    if (typeof name !== 'string' || !name.trim()) throw new HttpError(400, 'name is requires');

    const user = await prisma.user.create({
        data: {
            email,
            name: name.trim(),
        },
        select: {id: true, email: true, name: true, createdAt: true},
    });
    res.status(201).json(user);
}));

// List exercises
app.get('/exercises', asyncHandler(async (req, res) => {
    const exercises = await prisma.exercises.findMany({
        select: {id: true, name: true, muscleGroup: true},
        orderBy: {name: "asc"},
    });
    res.json(exercises);
}))

// Create a workout together with its entries, in one nested write
app.post('/workouts', asyncHandler(async (req, res) => {
    const {userId, title, notes, entries} = req.body;

    if (!isPosInt(userId)) throw new HttpError(400, 'userId must be a positive integer');
    if (typeof title !== 'string' || !title.trim()) throw new HttpError(400, 'title is required');
    if (notes !== undefined && typeof notes !== 'string') throw new HttpError(400, 'notes must be a string');
    if (!Array.isArray(entries) || entries.length === 0) throw new HttpError(400, 'entries must be a non-empty array');
    for (const e of entries) {
        if (!isPosInt(e.exerciseId) || !isPosInt(e.sets) || !isPosInt(e.reps) || typeof e.weightKg !== 'number' || e.weightKg < 0) 
            throw new HttpError(400, 'each entry needs exerciseId, sets, reps (positive integers) and weightKg (number >= 0)');
    }

    const workout = await prisma.workout.create({
        data: {
            title: title.trim(),
            notes, 
            userId,
            entries: {
                create: entries.map(({ exerciseId, sets, reps, weightKg}) => ({
                    exerciseId, 
                    sets,
                    reps,
                    weightKg,
                })),
            },
        },
        select: workoutSelect,
    });

    res.status(201).json(workout);
}));

// Get one workout with its exercises
app.get('/workouts/:id', asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if(!isPosInt(id)) throw new HttpError(400, 'id must be a positive integer');

    const workout = await prisma.workout.findUnique({
        where: {id},
        select: workoutSelect,
    });

    if (!workout) throw new HttpError(404, 'Workout not found');
    res.json(workout);
}));

const MUSCLE_GROUPS = ['CHEST', 'BACK', 'LEGS', 'SHOULDERS', 'ARMS', 'CORE'];

function parseDate(value, name) {
    const d = new Date(value);
    if(Number.isNaN(d.getTime())) throw new HttpError(400, `${name} must be a valid date (e.g. 2026-12-09)`);
    return d;
}

// Workout feed: filters + cursor pagination
app.get('/workouts', asyncHandler(async (req, res) => {
    const { userId, muscleGroup, from, to, cursor, limit } = req.query;

    const take = limit === undefined ? 10 : Number(limit);
    if(!Number.isInteger(take) || take < 1 || take > 50) {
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
        // relation filter: workouts that have at least one entry whose exercise is in this group
        where.entries = { some: { exercise: { muscleGroup } } };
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
        ...(cursorId && { cursor: { id: cursorId }, skip: 1 }), // returns the object on the right side if the cursorId exists and positive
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

    res.json({
        items,
        nextCursor: hasMore ? items[items.length - 1].id : null,
    });
}));

app.get('/users/:id/stats', asyncHandler( async (req, res) => {
    const id = Number(req.params.id);
    if(!isPosInt(id)) throw new HttpError(400, 'id must be a positive integer');

    const user = await prisma.user.findUnique({
        where: {id},
        select: {id: true, name: true},
    });
    if(!user) throw new HttpError(404, 'User not found');

    const [overall, perExercise] = await Promise.all([
        prisma.workout.aggregate({
            where: {userId:id},
            _count: {_all: true},
            _min: {performedAt: true},
            _max: {performedAt: true},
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
    const exercises = await prisma.exercises.findMany({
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
}))

// Create an exercise
app.post('/exercises', asyncHandler( async (req, res) => {
    const { name, muscleGroup } = req.body;

    if (typeof name !== 'string' || !name.trim()) throw new HttpError(400, 'name is required');
    if (!MUSCLE_GROUPS.includes(muscleGroup)) {
        throw new HttpError(400, `muscleGroup must be one of: ${MUSCLE_GROUPS.join(', ')}`);
    }
    const exercise = await prisma.exercises.create({
        data: {
            name: name.trim(), 
            muscleGroup
        },
        select: {id: true, name: true, muscleGroup: true},
    });
    res.status(201).json(exercise);
}));

// Merge exericse :id into :targetId, atomically
app.post('/exercises/:id/merge-into/:targetId', asyncHandler(async (req, res) => {
    const fromId = Number(req.params.id);
    const toId = Number(req.params.targetId);

    if (!isPosInt(fromId) || !isPosInt(toId)) throw new HttpError(400, 'ids must be positive integers');
    if (fromId === toId) throw new HttpError(400, 'cannot merge an exercise into itself');

    const result = await prisma.$transaction(async (tx) => {
        const from = await tx.exercises.findUnique({ where: {id: fromId} });
        const to = await tx.exercises.findUnique({ where: {id: toId} });

        if (!from || !to) throw new HttpError(404, 'Exercise not found');

        const entries = await tx.workoutExercise.findMany({ where: {exerciseId: fromId }});

        let moved = 0;
        let combined = 0;

        for (const entry of entries) {
            const existing = await tx.workoutExercise.findUnique({
                where: { workoutId_exerciseId: { workoutId: entry.workoutId, exerciseId: toId } },
            });

            if (existing) {
                await tx.workoutExercise.update({
                    where: { workoutId_exerciseId: { workoutId: entry.workoutId, exerciseId: toId } },
                    data: {
                        sets: existing.sets + entry.sets,
                        reps: Math.max(existing.reps, entry.reps),
                        weightKg: Math.max(existing.weightKg, entry.weightKg),
                    }
                });

                await tx.workoutExercise.delete({
                    where: { workoutId_exerciseId: { workoutId: entry.workoutId, exerciseId: fromId } },
                });
                combined++;
            } else {
                await tx.workoutExercise.update({
                    where: { workoutId_exerciseId: { workoutId: entry.workoutId, exerciseId: fromId } },
                    data: { exerciseId: toId },
                });
                moved++;
            }
        }

        // onDelete: Restrict makes this fail (P2003) if any entry still points at the old exercise
        await tx.exercises.delete({ where: { id: fromId } })

        return { merged: from.name, into: to.name, moved, combined };
    }, { timeout: 10000 });

    res.json(result);
}))

// Delete a user: workouts and entries go with them via onDelete: Cascade
app.delete('/users/:id', asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  if (!isPosInt(id)) throw new HttpError(400, 'id must be a positive integer');

  await prisma.user.delete({ where: { id } });   // missing user -> P2025 -> 404
  res.status(204).end();
}));

// Health check for load balancers and orchestrators
app.get('/health', async (req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: 'ok' });
  } catch (err) {
    console.error('Health check failed:', err.message);
    res.status(503).json({ status: 'database_unavailable' });
  }
});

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
