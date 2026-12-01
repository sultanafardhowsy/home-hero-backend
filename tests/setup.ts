process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret';
process.env.STRIPE_SECRET_KEY = 'sk_test_dummy';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_secret';
process.env.STRIPE_PRO_PRICE_ID = 'price_pro_test';
process.env.STRIPE_BUSINESS_PRICE_ID = 'price_business_test';
process.env.CLIENT_URL = 'http://localhost:3000';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { seedPlans } from '../src/data/setup';
import { resetSettingsCache } from '../src/services/settingsService';

let mongoServer: MongoMemoryServer;

jest.setTimeout(60000); // 60 seconds to allow for MongoDB binary download

beforeAll(async () => {
  // Start the in-memory MongoDB instance
  mongoServer = await MongoMemoryServer.create();
  const uri = mongoServer.getUri();
  
  // Connect Mongoose to the in-memory database
  // MongoDB driver 7.9 loads 'os' with a dynamic import(), which Jest doesn't support
  // (the handshake is then sent empty); hand it the module directly.
  await mongoose.connect(uri, { runtimeAdapters: { os: require('os') } } as any);
});

afterAll(async () => {
  // Disconnect Mongoose and stop the in-memory MongoDB instance
  await mongoose.disconnect();
  await mongoServer.stop();
});

// Every test starts with the default Free / Pro / Business plans.
beforeEach(async () => {
  await seedPlans();
});

afterEach(async () => {
  resetSettingsCache();
  // Clear all collections after each test to ensure test isolation
  const collections = mongoose.connection.collections;
  for (const key in collections) {
    const collection = collections[key];
    await collection?.deleteMany({});
  }
});
