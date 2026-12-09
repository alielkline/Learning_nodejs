import { Prisma } from '@prisma/client';

export class HttpError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

// Wraps an async route so rejected promises reach Express's error handling
export const asyncHandler = (fn) => async (req, res, next) => {
  try {
    await fn(req, res, next);
  } catch (error) {
    next(error);
  }
};

export function errorHandler(err, req, res, next) {
    if (err instanceof HttpError) {
        return res.status(err.status).json({error: err.message});
    }

    if (err instanceof Prisma.PrismaClientKnownRequestError) {
        switch (err.code) {
            case 'P2002': // unique constraint (e.g. duplicate email)
                return res.status(409).json({ error: 'Already exists', fields: err.meta?.target });
            case 'P2003': // foreign key constraint
                return res.status(400).json({
                    error: 'Foreign key constraint failed: a referenced record is missing, or other records still depend on this one',
                });
            case 'P2005': // record required by update/delete not found
                return res.status(404).json({ error: 'Record not found' });
        }
    }

    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
}

