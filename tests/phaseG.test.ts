import request from 'supertest';
import { app } from '../src/index';
import Booking from '../src/models/Booking';
import Payment from '../src/models/Payment';
import Provider from '../src/models/Provider';
import { register, setupProvider, auth, makeAdmin } from './helpers';

const day = (n: number) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);

describe('Saved services', () => {
  it('customers save and remove services; unavailable ones drop off the list', async () => {
    const a = await setupProvider('Plumbing', 30);
    const b = await setupProvider('Electrical', 20);
    const customer = await register('customer');
    const save = (id: string) => request(app).post(`/api/favorites/${id}`).set(auth(customer.token));

    expect((await save(a.listingId)).statusCode).toBe(201);
    expect((await save(a.listingId)).statusCode).toBe(201); // saving twice is fine
    await save(b.listingId);
    expect((await request(app).get('/api/favorites/ids').set(auth(customer.token))).body.sort()).toEqual([a.listingId, b.listingId].sort());

    let list = await request(app).get('/api/favorites').set(auth(customer.token));
    expect(list.body.map((l: any) => l.title)).toEqual(['Electrical service', 'Plumbing service']); // newest first
    expect(list.body[0].provider.user.email).toBeUndefined();

    // A suspended provider's service disappears from the list (but isn't forgotten).
    await Provider.updateOne({ _id: b.providerId }, { suspended: true });
    list = await request(app).get('/api/favorites').set(auth(customer.token));
    expect(list.body.map((l: any) => l.title)).toEqual(['Plumbing service']);

    await request(app).delete(`/api/favorites/${a.listingId}`).set(auth(customer.token));
    expect((await request(app).get('/api/favorites').set(auth(customer.token))).body).toEqual([]);

    // Only customers have saved services; strangers' lists are separate.
    expect((await request(app).get('/api/favorites').set(auth(a.token))).statusCode).toBe(403);
    expect((await request(app).post('/api/favorites/000000000000000000000000').set(auth(customer.token))).statusCode).toBe(404);
  });
});

describe('Receipts', () => {
  const paidBooking = async () => {
    const provider = await setupProvider('Plumbing', 80);
    const customer = await register('customer', 'Karim Hossain');
    const res = await request(app)
      .post('/api/bookings')
      .set(auth(customer.token))
      .send({ listingId: provider.listingId, date: day(3), time: '10:00', address: '12 Road 5' });
    const id = res.body._id as string;
    return { provider, customer, id };
  };

  it('is available to both sides once paid; only the provider sees the fee split', async () => {
    const { provider, customer, id } = await paidBooking();
    expect((await request(app).get(`/api/bookings/${id}/receipt`).set(auth(customer.token))).body.code).toBe('NOT_PAID');

    const paidAt = new Date('2026-12-05T08:00:00Z');
    await Booking.updateOne({ _id: id }, { status: 'Paid', paidAt, paymentStatus: 'paid', platformFee: 8, providerEarnings: 72 });
    await Payment.create({
      type: 'booking', booking: id, customer: customer.id, provider: provider.providerId, amount: 80, platformFee: 8,
      providerAmount: 72, stripeRef: 'cs_r', paymentIntentId: 'pi_r', payoutMethod: 'manual', payoutStatus: 'pending',
    });

    const mine = await request(app).get(`/api/bookings/${id}/receipt`).set(auth(customer.token));
    expect(mine.body).toMatchObject({
      number: `HH-20261205-${id.slice(-6).toUpperCase()}`,
      viewer: 'customer',
      amount: 80,
      refunded: 0,
      total: 80,
      currency: 'USD',
      service: { title: 'Plumbing service', price: 80 },
      address: '12 Road 5',
    });
    expect(mine.body.platformFee).toBeUndefined();

    const theirs = await request(app).get(`/api/bookings/${id}/receipt`).set(auth(provider.token));
    expect(theirs.body).toMatchObject({ viewer: 'provider', platformFee: 8, providerEarnings: 72 });

    const stranger = await register('customer');
    const otherProvider = await setupProvider();
    expect((await request(app).get(`/api/bookings/${id}/receipt`).set(auth(stranger.token))).statusCode).toBe(404);
    expect((await request(app).get(`/api/bookings/${id}/receipt`).set(auth(otherProvider.token))).statusCode).toBe(404);
    const admin = await makeAdmin();
    expect((await request(app).get(`/api/bookings/${id}/receipt`).set(auth(admin.token))).body.viewer).toBe('admin');
  });

  it('shows refunds, and payment totals count only what was kept', async () => {
    const { provider, customer, id } = await paidBooking();
    await Booking.updateOne({ _id: id }, { status: 'Cancelled', paidAt: new Date(), paymentStatus: 'partially_refunded', refundAmount: 40 });
    await Payment.create({
      type: 'booking', booking: id, customer: customer.id, provider: provider.providerId, amount: 80, platformFee: 4,
      providerAmount: 36, refundedAmount: 40, status: 'partially_refunded', stripeRef: 'cs_p', paymentIntentId: 'pi_p',
      payoutMethod: 'manual', payoutStatus: 'pending',
    });
    const receipt = await request(app).get(`/api/bookings/${id}/receipt`).set(auth(customer.token));
    expect(receipt.body).toMatchObject({ amount: 80, refunded: 40, total: 40 });

    expect((await request(app).get('/api/payments/me').set(auth(customer.token))).body.totals.spent).toBe(40);
    expect((await request(app).get('/api/payments/me').set(auth(provider.token))).body.totals).toEqual({ earned: 36, pendingPayout: 36 });
  });
});

describe('Provider insights', () => {
  it('summarises requests, completed jobs, earnings and acceptance by month', async () => {
    const provider = await setupProvider('Plumbing', 50);
    const customers = await Promise.all([register('customer'), register('customer'), register('customer')]);
    const ids: string[] = [];
    for (const [n, c] of customers.entries()) {
      const r = await request(app)
        .post('/api/bookings')
        .set(auth(c.token))
        .send({ listingId: provider.listingId, date: day(2), time: `1${n}:00`, address: 'x' });
      ids.push(r.body._id);
    }
    // One completed and paid, one declined, one still waiting.
    await request(app).patch(`/api/bookings/${ids[0]}/status`).set(auth(provider.token)).send({ status: 'Accepted' });
    await Booking.updateOne({ _id: ids[0] }, { status: 'Completed', completedAt: new Date(), paidAt: new Date() });
    await Payment.create({
      type: 'booking', booking: ids[0]!, customer: customers[0]!.id, provider: provider.providerId, amount: 50,
      platformFee: 5, providerAmount: 45, stripeRef: 'cs_i', paymentIntentId: 'pi_i', payoutMethod: 'manual', payoutStatus: 'pending',
    });
    await request(app).patch(`/api/bookings/${ids[1]}/status`).set(auth(provider.token)).send({ status: 'Cancelled' });

    const res = await request(app).get('/api/providers/me/insights?months=3').set(auth(provider.token));
    expect(res.statusCode).toBe(200);
    expect(res.body.months).toHaveLength(3);
    const thisMonth = res.body.months[2];
    expect(thisMonth).toMatchObject({ requests: 3, completed: 1, earnings: 45 });
    expect(res.body.totals).toMatchObject({ requests: 3, completed: 1, earnings: 45, acceptanceRate: 50 });
    expect(res.body.topServices[0]).toMatchObject({ title: 'Plumbing service', bookings: 3, completed: 1 });

    const customer = customers[0]!;
    expect((await request(app).get('/api/providers/me/insights').set(auth(customer.token))).statusCode).toBe(403);
  });
});
