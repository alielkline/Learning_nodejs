import { prisma } from './db.js';

console.log(await prisma.exercises.findMany({ orderBy: { name: 'asc' } }));
console.log(await prisma.user.findMany());

await prisma.$disconnect();