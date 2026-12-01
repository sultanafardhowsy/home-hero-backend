// Seeds default categories and plans and runs data migrations. Run with: npm run seed
// (The server also does this automatically on its first database connection.)
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import { getMongoUri } from './config/db';
import { runSetup } from './data/setup';

dotenv.config();

const run = async () => {
  await mongoose.connect(getMongoUri() as string);
  await runSetup();
  console.log('Seed done.');
  await mongoose.disconnect();
};

run().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
