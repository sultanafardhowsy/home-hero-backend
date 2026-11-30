import mongoose from 'mongoose';
import Service from '../models/Service';
import { DEFAULT_SERVICES } from '../data/defaultServices';

// One shared connection per process. On Vercel each function instance reuses it
// across requests instead of reconnecting every time.
let connecting: Promise<typeof mongoose> | null = null;

// MONGO_URI is the documented name. MONGODB_URI (used by Vercel's MongoDB integration)
// and other capitalizations such as "Mongodb_uri" are accepted too.
export const getMongoUri = (): string | undefined => {
  if (process.env.MONGO_URI) return process.env.MONGO_URI;
  const key = Object.keys(process.env).find((k) => /^mongo(db)?_uri$/i.test(k) && process.env[k]);
  return key ? process.env[key] : undefined;
};

const connectDB = async (): Promise<typeof mongoose> => {
  if (mongoose.connection.readyState === 1) return mongoose;
  if (!connecting) {
    const uri = getMongoUri();
    if (!uri) throw new Error('MONGO_URI is not set. Add your MongoDB connection string.');
    connecting = mongoose
      .connect(uri, { serverSelectionTimeoutMS: 10_000 })
      .then(async (conn) => {
        console.log(`MongoDB Connected: ${conn.connection.host}`);
        await seedCatalogIfEmpty();
        return conn;
      })
      .catch((err) => {
        connecting = null; // allow a retry on the next request
        throw err;
      });
  }
  return connecting;
};

// A brand-new database gets the default home-service catalog so the site isn't empty.
const seedCatalogIfEmpty = async () => {
  if ((await Service.estimatedDocumentCount()) > 0) return;
  await Service.insertMany(DEFAULT_SERVICES);
  console.log(`Seeded ${DEFAULT_SERVICES.length} default services`);
};

export default connectDB;
