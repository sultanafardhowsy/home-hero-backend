process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';

let mongoServer: MongoMemoryServer;

jest.setTimeout(60000); // 60 seconds to allow for MongoDB binary download

beforeAll(async () => {
  // Start the in-memory MongoDB instance
  mongoServer = await MongoMemoryServer.create();
  const uri = mongoServer.getUri();
  
  // Connect Mongoose to the in-memory database
  await mongoose.connect(uri);
});

afterAll(async () => {
  // Disconnect Mongoose and stop the in-memory MongoDB instance
  await mongoose.disconnect();
  await mongoServer.stop();
});

afterEach(async () => {
  // Clear all collections after each test to ensure test isolation
  const collections = mongoose.connection.collections;
  for (const key in collections) {
    const collection = collections[key];
    await collection?.deleteMany({});
  }
});
