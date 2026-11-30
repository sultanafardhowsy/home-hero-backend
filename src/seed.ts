// Seeds the home-service catalog. Run with: npm run seed
// Safe to run more than once: existing services (matched by name) are left alone.
// (A new, empty database is also seeded automatically on the server's first connection.)
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import Service from './models/Service';
import { getMongoUri } from './config/db';
import { DEFAULT_SERVICES } from './data/defaultServices';

dotenv.config();

const run = async () => {
  await mongoose.connect(getMongoUri() as string);
  let added = 0;
  for (const s of DEFAULT_SERVICES) {
    const result = await Service.updateOne({ name: s.name }, { $setOnInsert: s }, { upsert: true });
    if (result.upsertedCount) added++;
  }
  console.log(`Seed done: ${added} added, ${DEFAULT_SERVICES.length - added} already existed.`);
  await mongoose.disconnect();
};

run().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
