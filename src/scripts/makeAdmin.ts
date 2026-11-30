// Promotes an existing account to admin. Admins can't sign up through the app.
// Usage: npm run make-admin -- someone@example.com
// Uses MONGO_URI from .env, so point it at the database you want to change.
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import User from '../models/User';
import { getMongoUri } from '../config/db';

dotenv.config();

const run = async () => {
  const email = String(process.argv[2] || '').trim().toLowerCase();
  if (!email) throw new Error('Pass the email of an existing account: npm run make-admin -- you@example.com');
  await mongoose.connect(getMongoUri() as string);
  const user = await User.findOneAndUpdate({ email }, { role: 'admin' }, { returnDocument: 'after' });
  console.log(user ? `${user.email} is now an admin. Log out and back in to see the admin dashboard.` : `No account found for ${email}. Sign up first, then run this again.`);
  await mongoose.disconnect();
};

run().catch((err) => {
  console.error('make-admin failed:', err.message);
  process.exit(1);
});
