import request from 'supertest';
import { app } from '../src/index';
import User from '../src/models/User';
import Service from '../src/models/Service';
import Provider from '../src/models/Provider';

let counter = 0;

export const register = async (role: 'customer' | 'provider', name: string = role) => {
  counter++;
  const res = await request(app)
    .post('/api/auth/register')
    .send({ name: `${name} ${counter}`, email: `${role}${counter}@example.com`, password: 'password123', role });
  return { token: res.body.token as string, id: res.body._id as string };
};

export const makeAdmin = async () => {
  const customer = await register('customer', 'admin');
  await User.updateOne({ _id: customer.id }, { role: 'admin' });
  return customer;
};

export const createService = (name = 'Plumbing', category = name) =>
  Service.create({ name, category, description: `${name} jobs` });

// A provider with one skill and a fixed rate, ready to receive bookings.
export const setupProvider = async (skill = 'Plumbing', pricing = 80) => {
  const provider = await register('provider');
  await request(app)
    .patch('/api/providers/me')
    .set('Authorization', `Bearer ${provider.token}`)
    .send({ skills: [skill], pricing, businessName: 'Fix-It Co' });
  const profile = await Provider.findOne({ user: provider.id });
  return { ...provider, providerId: String(profile!._id) };
};

export const tomorrow = () => new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

export const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
