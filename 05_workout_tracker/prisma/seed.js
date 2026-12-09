import { prisma } from '../database/db.js';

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
    await prisma.exercises.upsert({ // update if it exists, otherwise create it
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