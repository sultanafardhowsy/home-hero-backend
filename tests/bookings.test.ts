import request from 'supertest';
import { app } from '../src/index';
import Booking from '../src/models/Booking';
import { register, createService, setupProvider, tomorrow, auth, makeAdmin } from './helpers';

describe('Booking flow', () => {
  let customer: { token: string; id: string };
  let provider: { token: string; id: string; providerId: string; listingId: string };
  let serviceId: string;

  beforeEach(async () => {
    serviceId = String((await createService('Plumbing'))._id);
    provider = await setupProvider('Plumbing', 80);
    customer = await register('customer');
  });

  const book = (overrides: Record<string, unknown> = {}) =>
    request(app)
      .post('/api/bookings')
      .set(auth(customer.token))
      .send({
        listingId: provider.listingId,
        date: tomorrow(),
        time: '10:00',
        address: '12 Main Road',
        ...overrides,
      });

  const setStatus = (token: string, id: string, status: string) =>
    request(app).patch(`/api/bookings/${id}/status`).set(auth(token)).send({ status });

  it('rejects bookings without a token', async () => {
    const res = await request(app).post('/api/bookings').send({});
    expect(res.statusCode).toBe(401);
  });

  it('uses the provider price, ignoring a price sent by the client', async () => {
    const res = await book({ price: 1 });
    expect(res.statusCode).toBe(201);
    expect(res.body.price).toBe(80);
    expect(res.body.status).toBe('Pending');
  });

  it('refuses a paused service', async () => {
    await request(app).patch(`/api/listings/${provider.listingId}/status`).set(auth(provider.token)).send({ status: 'paused' });
    const res = await book();
    expect(res.statusCode).toBe(404);
  });

  it('refuses dates in the past', async () => {
    const res = await book({ date: '2020-01-01' });
    expect(res.statusCode).toBe(400);
  });

  it('refuses a duplicate open request', async () => {
    await book();
    const res = await book();
    expect(res.statusCode).toBe(409);
  });

  it('providers cannot create bookings', async () => {
    const res = await request(app)
      .post('/api/bookings')
      .set(auth(provider.token))
      .send({ listingId: provider.listingId, date: tomorrow(), time: '10:00', address: 'x' });
    expect(res.statusCode).toBe(403);
  });

  it('provider accepts, marks done after payment, customer confirms', async () => {
    const { body: booking } = await book();

    expect((await setStatus(provider.token, booking._id, 'Accepted')).statusCode).toBe(200);
    // Cannot skip the payment step.
    expect((await setStatus(provider.token, booking._id, 'Completed')).statusCode).toBe(409);

    // Simulate the Stripe webhook (phase 2) marking it paid.
    await Booking.updateOne({ _id: booking._id }, { status: 'Paid' });

    expect((await setStatus(provider.token, booking._id, 'In Progress')).statusCode).toBe(200);
    // "Completed" from a provider means "done, waiting for the customer to confirm".
    const done = await setStatus(provider.token, booking._id, 'Completed');
    expect(done.statusCode).toBe(200);
    expect(done.body.status).toBe('Awaiting Confirmation');
    expect(done.body.workDoneAt).toBeTruthy();
    expect(done.body.completedAt).toBeUndefined();

    // Only the customer can confirm it.
    expect((await setStatus(provider.token, booking._id, 'Completed')).statusCode).toBe(409);
    const confirmed = await setStatus(customer.token, booking._id, 'Completed');
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.body.completedAt).toBeTruthy();
    expect(confirmed.body.statusHistory.map((h: any) => h.status)).toEqual([
      'Pending',
      'Accepted',
      'In Progress',
      'Awaiting Confirmation',
      'Completed',
    ]);
  });

  it('nobody can set Paid through the status endpoint', async () => {
    const { body: booking } = await book();
    await setStatus(provider.token, booking._id, 'Accepted');
    const res = await setStatus(customer.token, booking._id, 'Paid');
    expect(res.statusCode).toBe(400);
  });

  it('customer cannot accept their own request', async () => {
    const { body: booking } = await book();
    const res = await setStatus(customer.token, booking._id, 'Accepted');
    expect(res.statusCode).toBe(409);
  });

  it('customer can cancel before payment and records who cancelled', async () => {
    const { body: booking } = await book();
    const res = await request(app)
      .patch(`/api/bookings/${booking._id}/status`)
      .set(auth(customer.token))
      .send({ status: 'Cancelled', reason: 'Fixed it myself' });
    expect(res.statusCode).toBe(200);
    expect(res.body.cancelledBy).toBe('customer');
    expect(res.body.cancelReason).toBe('Fixed it myself');
  });

  it('other users cannot see or change a booking', async () => {
    const { body: booking } = await book();
    const stranger = await register('customer');
    const otherProvider = await setupProvider('Plumbing');

    expect((await request(app).get(`/api/bookings/${booking._id}`).set(auth(stranger.token))).statusCode).toBe(403);
    expect((await setStatus(otherProvider.token, booking._id, 'Accepted')).statusCode).toBe(403);
  });

  it('lists bookings for each side without leaking password hashes', async () => {
    await book();
    const mine = await request(app).get('/api/bookings').set(auth(customer.token));
    expect(mine.body).toHaveLength(1);
    expect(mine.body[0].provider.businessName).toBe('Fix-It Co');

    const jobs = await request(app).get('/api/bookings').set(auth(provider.token));
    expect(jobs.body).toHaveLength(1);
    expect(jobs.body[0].customer.email).toBeTruthy();
    expect(jobs.body[0].customer.password).toBeUndefined();
  });

  it('admin stats count bookings (revenue is covered in payments tests)', async () => {
    await book();
    const admin = await makeAdmin();

    const res = await request(app).get('/api/admin/stats').set(auth(admin.token));
    expect(res.statusCode).toBe(200);
    expect(res.body.activeBookings).toBe(1);
    expect(res.body.totalRevenue).toBe(0);
    expect(res.body.totalProviders).toBe(1);

    const denied = await request(app).get('/api/admin/stats').set(auth(customer.token));
    expect(denied.statusCode).toBe(403);
  });
});
