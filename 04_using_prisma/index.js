import { prisma } from "./db.js";

await prisma.post.deleteMany();
await prisma.user.deleteMany();

// CREATE: insert a user with a nested post in on call
const ali = await prisma.user.create({
    data: {
        name: 'Ali',
        email: 'ali@example.com',
        posts: {create: { title: 'My First post' }},
    },
});
console.log('Created:', ali);

// READ: all users, including their posts
const users = await prisma.user.findMany({ include: {posts: true} });
console.log("All: ", JSON.stringify(users, null, 2)); // value, replacer(in case of empty), space


// READ: one user by a unique field
const found = await prisma.user.findUnique({ where: {email: 'ali@example.com'} });
console.log("Found: ", found);

// READ: filtering
const published = await prisma.post.findMany({ where: {published: true} });
console.log("Published Posts: ", JSON.stringify(published, null, 2));

// UPDATE
const updated = await prisma.user.update({
    where: {id: ali.id},
    data: {name: 'Ali A.'},
});
console.log('Updated:', updated);

// READ: find the first port by the author id
const post = await prisma.post.findFirst({ where: { authorId: ali.id } });

const postUpdate = await prisma.post.update({
  where: { id: post.id },
  data: { published: true },
});
console.log('Updated Post:', postUpdate);

// READ: filtering
const published2 = await prisma.post.findMany({ where: {published: true} });
console.log("Published Posts: ", JSON.stringify(published2, null, 2));


// DELETE (posts first, because they referenc ethe user)
await prisma.post.deleteMany({ where: {authorId: ali.id} });
await prisma.user.deleteMany({ where: {id: ali.id} });

await prisma.$disconnect(); // like pool.end()