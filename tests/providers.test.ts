import request from 'supertest';
import { app } from '../src/index';
import Provider from '../src/models/Provider';
import { register, createService, setupProvider, auth, makeAdmin } from './helpers';

describe('Provider plans and services', () => {
  it('new providers start free with an empty profile', async () => {
    const provider = await register('provider');
    const res = await request(app).get('/api/providers/me').set(auth(provider.token));
    expect(res.statusCode).toBe(200);
    expect(res.body.plan).toBe('free');
    expect(res.body.serviceLimit).toBe(1);
    expect(res.body.canAddMoreServices).toBe(true);
  });

  it('free plan allows one service and asks to upgrade for more', async () => {
    const provider = await register('provider');
    const ok = await request(app)
      .patch('/api/providers/me')
      .set(auth(provider.token))
      .send({ skills: ['Plumbing'] });
    expect(ok.statusCode).toBe(200);
    expect(ok.body.canAddMoreServices).toBe(false);

    const blocked = await request(app)
      .patch('/api/providers/me')
      .set(auth(provider.token))
      .send({ skills: ['Plumbing', 'Electrical'] });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.body.code).toBe('UPGRADE_REQUIRED');
  });

  it('pro plan allows unlimited services', async () => {
    const provider = await register('provider');
    await Provider.updateOne({ user: provider.id }, { plan: 'pro' });
    const res = await request(app)
      .patch('/api/providers/me')
      .set(auth(provider.token))
      .send({ skills: ['Plumbing', 'Electrical', 'Painting'] });
    expect(res.statusCode).toBe(200);
    expect(res.body.skills).toHaveLength(3);
    expect(res.body.serviceLimit).toBeNull();
  });

  it('customers cannot use provider endpoints', async () => {
    const customer = await register('customer');
    const res = await request(app).get('/api/providers/me').set(auth(customer.token));
    expect(res.statusCode).toBe(403);
  });

  it('lists providers for a service, without password hashes', async () => {
    const service = await createService('Plumbing');
    await setupProvider('Plumbing');
    await setupProvider('Painting');

    const res = await request(app).get(`/api/services/${service._id}/providers`);
    expect(res.statusCode).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].user.name).toBeTruthy();
    expect(res.body[0].user.password).toBeUndefined();
  });

  it('search escapes regex characters', async () => {
    const res = await request(app).get('/api/providers?q=(((');
    expect(res.statusCode).toBe(200);
  });
});

describe('Service catalog', () => {
  it('anyone can list services', async () => {
    await createService('Cleaning');
    const res = await request(app).get('/api/services');
    expect(res.statusCode).toBe(200);
    expect(res.body).toHaveLength(1);
  });

  it('only admins can add services', async () => {
    const body = { name: 'Roofing', category: 'Roofing', description: 'Roofs' };
    expect((await request(app).post('/api/services').send(body)).statusCode).toBe(401);

    const customer = await register('customer');
    expect((await request(app).post('/api/services').set(auth(customer.token)).send(body)).statusCode).toBe(403);

    const admin = await makeAdmin();
    expect((await request(app).post('/api/services').set(auth(admin.token)).send(body)).statusCode).toBe(201);
  });
});
