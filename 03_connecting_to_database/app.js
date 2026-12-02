import express from 'express';
import {getUsers, createUser} from './users.js';

const app = express();
app.use(express.json()); // for parsing JSON bodies
app.use(express.urlencoded({ extended: true })); // for parsing Form bodies

app.get('/users', async (req, res, next) => {
    try{
        res.json(await getUsers());
    } catch(err) {
        next(err);
    }
});

app.post('/users', async (req, res, next) => {
    try {
        const {name, email} = req.body;
        res.status(201).json(await createUser(name, email));
    } catch(err) {
        if (err.code === '23505') {
            return res.status(409).json({error: 'Email already exists'});
        }
        next(err);
    }
})

app.listen(3000);