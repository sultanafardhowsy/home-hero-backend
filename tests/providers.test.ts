import request from 'supertest';
import { app } from '../src/index';
import Provider from '../src/models/Provider';
import { register, createService, createListing, setupProvider, auth, makeAdmin } from './helpers';

describe('Provider plans and entitlement', () => {
  it('new providers start on Free with a 1-service limit', async () => {
    const provider = await register('provider');
    const res = await request(app).get('/api/providers/me').set(auth(provider.token));
    expect(res.statusCode).toBe(200);
    expect(res.body.plan).toBe('free');
    expect(res.body.entitlement).toMatchObject({ plan: 'free', limit: 1, activeCount: 0, canActivateMore: true });
  });

  it('free plan allows one active service and asks to upgrade for more', async () => {
    const provider = await register('provider');
    expect((await createListing(provider.token, 'Plumbing')).statusCode).toBe(201);

    const blocked = await createListing(provider.token, 'Electrical');
    expect(blocked.statusCode).toBe(403);
    expect(blocked.body.code).toBe('UPGRADE_REQUIRED');

    // Saving as a draft is allowed; it doesn't count toward the limit.
    const draft = await createListing(provider.token, 'Electrical', { publish: false });
    expect(draft.statusCode).toBe(201);
    expect(draft.body.status).toBe('draft');

    const me = await request(app).get('/api/providers/me').set(auth(provider.token));
    expect(me.body.entitlement).toMatchObject({ activeCount: 1, canActivateMore: false });
  });

  it('the limit comes from the plan table, not the code', async () => {
    const provider = await register('provider');
    await Provider.updateOne({ user: provider.id }, { plan: 'business' });
    for (const key of ['Plumbing', 'Electrical', 'Painting', 'Cleaning', 'Roofing', 'Carpentry', 'Gardening']) {
      expect((await createListing(provider.token, key)).statusCode).toBe(201);
    }
    const me = await request(app).get('/api/providers/me').set(auth(provider.token));
    expect(me.body.entitlement).toMatchObject({ plan: 'business', limit: null, activeCount: 7 });
  });

  it('unknown plan keys fall back to Free', async () => {
    const provider = await register('provider');
    await Provider.updateOne({ user: provider.id }, { plan: 'made-up' });
    await createListing(provider.token, 'Plumbing');
    expect((await createListing(provider.token, 'Electrical')).statusCode).toBe(403);
  });

  it('customers cannot use provider endpoints', async () => {
    const customer = await register('customer');
    expect((await request(app).get('/api/providers/me').set(auth(customer.token))).statusCode).toBe(403);
    expect((await createListing(customer.token)).statusCode).toBe(403);
  });

  it('lists providers that have an active service in a category, without password hashes', async () => {
    const service = await createService('Plumbing');
    await setupProvider('Plumbing');
    await setupProvider('Painting');

    const res = await request(app).get('/api/providers?category=Plumbing');
    expect(res.statusCode).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].user.name).toBeTruthy();
    expect(res.body[0].user.password).toBeUndefined();

    // Legacy endpoint used by the previous frontend still works.
    const legacy = await request(app).get(`/api/services/${service._id}/providers`);
    expect(legacy.body).toHaveLength(1);
    expect(legacy.body[0].pricing).toBe(80);
  });

  it('public provider profile includes their active services', async () => {
    const provider = await setupProvider('Plumbing');
    const res = await request(app).get(`/api/providers/${provider.providerId}`);
    expect(res.statusCode).toBe(200);
    expect(res.body.listings).toHaveLength(1);
    expect(res.body.stripeCustomerId).toBeUndefined();
    expect(res.body.skills).toBeUndefined();
  });

  it('search escapes regex characters', async () => {
    expect((await request(app).get('/api/providers?q=(((')).statusCode).toBe(200);
    expect((await request(app).get('/api/listings?area=(((')).statusCode).toBe(200);
  });
});

describe('Categories and plans', () => {
  it('anyone can list categories and plans', async () => {
    await createService('Cleaning');
    const res = await request(app).get('/api/categories');
    expect(res.statusCode).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0]).toMatchObject({ key: 'Cleaning', listingCount: 0 });

    const plans = await request(app).get('/api/plans');
    expect(plans.body.map((p: any) => [p.key, p.serviceLimit])).toEqual([['free', 1], ['pro', 5], ['business', null]]);
    expect(plans.body[0].stripePriceId).toBeUndefined();
  });

  it('only admins can add categories', async () => {
    const body = { key: 'Roofing', name: 'Roofing', nameBn: 'ছাদের কাজ' };
    expect((await request(app).post('/api/categories').send(body)).statusCode).toBe(401);
    const customer = await register('customer');
    expect((await request(app).post('/api/categories').set(auth(customer.token)).send(body)).statusCode).toBe(403);
    const admin = await makeAdmin();
    expect((await request(app).post('/api/categories').set(auth(admin.token)).send(body)).statusCode).toBe(201);
    expect((await request(app).post('/api/categories').set(auth(admin.token)).send(body)).statusCode).toBe(409);
  });
});
