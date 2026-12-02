// users.js

import {query} from './db.js';

export async function createUser(name, email) {
    const {rows} = await query(
        'INSERT INTO users (name, email) VALUES ($1, $2) RETURNING *',
        [name, email]
    );
    console.log(rows);
    console.log(rows[0]);
    return rows[0];
}

export async function getUsers() {
    const {rows} = await query(
        `SELECT * FROM users ORDER BY id`
    );
    return rows;
}

export async function getUserById(id) {
    const {rows} = await query(
        `SELECT * FROM users WHERE id = $1`, [id]
    );
    return rows[0] ?? null;
}

export async function updateUser(id, name) {
    const {rows} = await query(
        `UPDATE users SET name = $1 WHERE id = $2`, [name, id]
    );
    return rows[0] ?? null;
}

export async function deleteUser(id) {
    const {rowCount} = await query(
        `DELETE FROM users WHERE id = $1`, [id]
    );
    return rowCount > 0;
}