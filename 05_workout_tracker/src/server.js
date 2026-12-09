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

app.use(errorHandler);

const PORT = process.env.PORT ?? 3000;
app.listen(PORT, () => console.log(`Listening on http://localhost:${PORT}`)); 


