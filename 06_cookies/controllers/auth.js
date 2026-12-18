const mongoose = require('mongoose');
const mongoUri = process.env.MONGODB_URI;
const User = require('../models/user');

if (!mongoUri) {
  console.error('Missing MONGODB_URI. Add it to 06_cookies/.env.');
  process.exit(1);
}

exports.getLogin = (req, res, next) => {
    res.render('auth/login', {
        path: 'login',
        pageTitle: 'Login',
        isAuthenticated: false,
    });
};

exports.postLogin = (req, res, next) => {
    User.findOne()
        .then(user => {
            if (!user) {
                return next(new Error('No user exists in the database.'));
            }
            req.session.isLoggedIn = true;
            req.session.user = user._id.toString();
            req.session.save((err) => {
                console.log(err);
                res.redirect('/');
            })
        })
        .catch(err => console.log(err));
}

exports.postLogout = (req, res, next) => {
    req.session.destroy((err) => {
        console.log(err);
        res.redirect('/');
    });

}