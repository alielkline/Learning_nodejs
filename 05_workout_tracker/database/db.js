import {PrismaClient} from '@prisma/client';

export const prisma = new PrismaClient({
    log: ['query', 'error'], // prints the SQL query for every call. 
});