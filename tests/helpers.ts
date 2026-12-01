import request from 'supertest';
import { app } from '../src/index';
import User from '../src/models/User';
import Category from '../src/models/Category';
import Provider from '../src/models/Provider';

let counter = 0;

export const register = async (role: 'customer' | 'provider', name: string = role, approve = true) => {
  counter++;
  const res = await request(app)
    .post('/api/auth/register')
    .send({ name: `${name} ${counter}`, email: `${role}${counter}@example.com`, password: 'password123', role });
  // Providers must be approved before customers can book them; most tests start from an approved one.
  if (role === 'provider' && approve) await Provider.updateOne({ user: res.body._id }, { approvalStatus: 'approved' });
  return { token: res.body.token as string, id: res.body._id as string };
};

export const makeAdmin = async () => {
  const customer = await register('customer', 'admin');
  await User.updateOne({ _id: customer.id }, { role: 'admin' });
  return customer;
};

/** Finds or creates a category (e.g. "Plumbing"). */
export const createCategory = async (key = 'Plumbing', name = key) =>
  (await Category.findOne({ key })) || Category.create({ key, name, description: `${name} jobs` });

// Kept for older tests: a "service" in the catalog is now a category.
export const createService = createCategory;

export const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

/** Publishes a listing for a provider; returns the API response. */
export const createListing = async (token: string, categoryKey = 'Plumbing', overrides: Record<string, unknown> = {}) => {
  const category = await createCategory(categoryKey);
  return request(app)
    .post('/api/listings')
    .set(auth(token))
    .send({ category: String(category._id), title: `${categoryKey} service`, price: 80, ...overrides });
};

// A provider with one active listing at a fixed price, ready to receive bookings.
export const setupProvider = async (categoryKey = 'Plumbing', price = 80) => {
  const provider = await register('provider');
  await request(app).patch('/api/providers/me').set(auth(provider.token)).send({ businessName: 'Fix-It Co' });
  const listing = await createListing(provider.token, categoryKey, { price });
  if (listing.statusCode !== 201) throw new Error(`setupProvider: ${listing.statusCode} ${JSON.stringify(listing.body)}`);
  const profile = await Provider.findOne({ user: provider.id });
  return { ...provider, providerId: String(profile!._id), listingId: String(listing.body._id) };
};

export const tomorrow = () => new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
