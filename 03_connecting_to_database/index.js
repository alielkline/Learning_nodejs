import { createUser, getUsers, getUserById, updateUser, deleteUser } from './users.js';
import pool from './db.js';

const u = await createUser('Ali', 'ali@example.com');
console.log('Created: ', u);

console.log('Ali:', await getUsers());
console.log('Updated:', await updateUser(u.id, 'Ali Ayman'));
console.log('Deleted:', await deleteUser(u.id));

await pool.end();