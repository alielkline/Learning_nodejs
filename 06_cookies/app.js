const path = require('path');
require('dotenv/config');

const express = require('express');
const bodyParser = require('body-parser');
const mongoose = require('mongoose');

const errorController = require('./controllers/error');
const User = require('./models/user');

const app = express();

app.set('view engine', 'ejs');
app.set('views', 'views');

const adminRoutes = require('./routes/admin');
const shopRoutes = require('./routes/shop');
const authRoutes = require('./routes/auth');


app.use(bodyParser.urlencoded({ extended: false }));
app.use(express.static(path.join(__dirname, 'public')));

app.use((req, res, next) => {
  User.findOne()
    .then(user => {
      if (!user) {
        return next(new Error('No user exists in the database.'));
      }
      req.user = user;
      next();
    })
    .catch(next);
});

app.use('/admin', adminRoutes);
app.use(shopRoutes);
app.use(authRoutes);

app.use(errorController.get404);

const mongoUri = process.env.MONGODB_URI;

if (!mongoUri) {
  console.error('Missing MONGODB_URI. Add it to 06_cookies/.env.');
  process.exit(1);
}

mongoose
  .connect(mongoUri)
  .then(async () => {
    const user = await User.findOne();
    if (!user) {
      await new User({
        name: 'Max',
        email: 'max@test.com',
        cart: {
          items: []
        }
      }).save();
    }
    app.listen(3000);
  })
  .catch(err => {
    console.error(err);
  });
