import request from 'supertest';
import { app } from '../src/index';
import { getStripe } from '../src/config/stripe';
import Booking from '../src/models/Booking';
import Payment from '../src/models/Payment';
import { register, setupProvider, auth, makeAdmin } from './helpers';
import { localToday, slotStart } from '../src/services/scheduleService';

const stripe = getStripe();

const sendWebhook = (type: string, object: Record<string, unknown>) => {
  const payload = JSON.stringify({ id: `evt_${Math.random()}`, object: 'event', type, data: { object } });
  const header = stripe.webhooks.generateTestHeaderString({ payload, secret: 'whsec_test_secret' });
  return request(app).post('/api/payments/webhook').set('Content-Type', 'application/json').set('Stripe-Signature', header).send(payload);
};

const paidSession = (bookingId: string, customerId: string, payoutMethod = 'manual') => ({
  id: `cs_${bookingId}`,
  object: 'checkout.session',
  mode: 'payment',
  payment_status: 'paid',
  amount_total: 8000,
  currency: 'usd',
  payment_intent: `pi_${bookingId}`,
  metadata: { type: 'booking', bookingId, customerId, payoutMethod },
});

/** Local date `days` from today, e.g. "2026-12-04". */
const dayPlus = (days: number) => {
  const [y, m, d] = localToday().split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10);
};

const setStatus = (token: string, id: string, status: string, extra: Record<string, unknown> = {}) =>
  request(app).patch(`/api/bookings/${id}/status`).set(auth(token)).send({ status, ...extra });

describe('Time slots', () => {
  it('lists the provider hours as hourly slots and hides taken ones', async () => {
    const provider = await setupProvider();
    const customer = await register('customer');
    const date = dayPlus(3);

    const before = await request(app).get(`/api/listings/${provider.listingId}/slots?date=${date}`);
    expect(before.statusCode).toBe(200);
    expect(before.body.slots).toHaveLength(9); // 09:00 ... 17:00
    expect(before.body.slots[0]).toEqual({ time: '09:00', available: true });

    const booked = await request(app)
      .post('/api/bookings')
      .set(auth(customer.token))
      .send({ listingId: provider.listingId, date, time: '11:00', address: '1 Road' });
    expect(booked.statusCode).toBe(201);
    expect(new Date(booked.body.startsAt).toISOString()).toBe(slotStart(date, '11:00').toISOString());

    const after = await request(app).get(`/api/listings/${provider.listingId}/slots?date=${date}`);
    expect(after.body.slots.find((s: any) => s.time === '11:00').available).toBe(false);
  });

  it('refuses a taken slot, a time outside working hours, and frees the slot on cancel', async () => {
    const provider = await setupProvider();
    const a = await register('customer');
    const b = await register('customer');
    const date = dayPlus(2);
    const book = (token: string, time: string) =>
      request(app).post('/api/bookings').set(auth(token)).send({ listingId: provider.listingId, date, time, address: '1 Road' });

    const first = await book(a.token, '10:00');
    expect(first.statusCode).toBe(201);
    const clash = await book(b.token, '10:00');
    expect(clash.statusCode).toBe(409);
    expect(clash.body.code).toBe('SLOT_UNAVAILABLE');
    expect((await book(b.token, '20:00')).statusCode).toBe(409);
    expect((await book(b.token, '10:30')).statusCode).toBe(409);

    await setStatus(a.token, first.body._id, 'Cancelled');
    expect((await book(b.token, '10:00')).statusCode).toBe(201);
  });

  it('providers set their own working hours; days off have no slots', async () => {
    const provider = await setupProvider();
    const date = dayPlus(4);
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    const other = (weekday + 1) % 7;

    const bad = await request(app).patch('/api/providers/me').set(auth(provider.token)).send({ workingHours: [{ day: other, start: '18:00', end: '09:00' }] });
    expect(bad.statusCode).toBe(400);
    const empty = await request(app).patch('/api/providers/me').set(auth(provider.token)).send({ workingHours: [] });
    expect(empty.statusCode).toBe(400);

    const ok = await request(app)
      .patch('/api/providers/me')
      .set(auth(provider.token))
      .send({ workingHours: [{ day: other, start: '10:00', end: '13:00' }] });
    expect(ok.statusCode).toBe(200);
    expect(ok.body.workingHours).toEqual([{ day: other, start: '10:00', end: '13:00' }]);

    const off = await request(app).get(`/api/listings/${provider.listingId}/slots?date=${date}`);
    expect(off.body.slots).toEqual([]);
    const on = await request(app).get(`/api/listings/${provider.listingId}/slots?date=${dayPlus(5)}`);
    expect(on.body.slots.map((s: any) => s.time)).toEqual(['10:00', '11:00', '12:00']);
  });
});

describe('Cancellation refunds', () => {
  // A paid booking `daysAhead` days from now at 10:00.
  const paidBooking = async (daysAhead: number, payoutMethod = 'manual') => {
    const provider = await setupProvider('Plumbing', 80);
    const customer = await register('customer');
    const res = await request(app)
      .post('/api/bookings')
      .set(auth(customer.token))
      .send({ listingId: provider.listingId, date: dayPlus(daysAhead), time: '10:00', address: '1 Road' });
    const bookingId = res.body._id as string;
    await setStatus(provider.token, bookingId, 'Accepted');
    await sendWebhook('checkout.session.completed', paidSession(bookingId, customer.id, payoutMethod));
    return { provider, customer, bookingId };
  };

  it('full refund when the customer cancels 24 hours or more before', async () => {
    const refund = jest.spyOn(stripe.refunds, 'create').mockResolvedValue({ id: 're_full' } as any);
    const { customer, bookingId } = await paidBooking(3);

    const quote = await request(app).get(`/api/bookings/${bookingId}/cancellation`).set(auth(customer.token));
    expect(quote.body).toMatchObject({ canCancel: true, refundPercent: 100, refundAmount: 80 });

    const res = await setStatus(customer.token, bookingId, 'Cancelled');
    expect(res.statusCode).toBe(200);
    expect(res.body.paymentStatus).toBe('refunded');
    expect(res.body.refundAmount).toBe(80);
    expect(refund).toHaveBeenCalledWith({ payment_intent: `pi_${bookingId}` });
    expect((await Payment.findOne({ booking: bookingId }))!.payoutStatus).toBe('not_due');
  });

  it('50% refund when the customer cancels later; the provider keeps their share of the rest', async () => {
    const refund = jest.spyOn(stripe.refunds, 'create').mockResolvedValue({ id: 're_half' } as any);
    const { customer, bookingId } = await paidBooking(1, 'connect');
    // The job starts in 2 hours.
    await Booking.updateOne({ _id: bookingId }, { startsAt: new Date(Date.now() + 2 * 3_600_000) });

    const quote = await request(app).get(`/api/bookings/${bookingId}/cancellation`).set(auth(customer.token));
    expect(quote.body).toMatchObject({ refundPercent: 50, refundAmount: 40 });

    const res = await setStatus(customer.token, bookingId, 'Cancelled');
    expect(res.body.paymentStatus).toBe('partially_refunded');
    expect(res.body.refundAmount).toBe(40);
    expect(res.body.providerEarnings).toBe(36); // half of $72
    expect(res.body.platformFee).toBe(4);
    expect(refund).toHaveBeenCalledWith({
      payment_intent: `pi_${bookingId}`,
      amount: 4000,
      reverse_transfer: true,
      refund_application_fee: true,
    });
    const payment = await Payment.findOne({ booking: bookingId });
    expect(payment).toMatchObject({ status: 'partially_refunded', refundedAmount: 40, providerAmount: 36 });
    const notes = await request(app).get('/api/notifications').set(auth(customer.token));
    expect(notes.body.notifications.map((n: any) => n.body)).toContain('$40 of your $80 payment has been refunded. It can take 5–10 days to appear.');
  });

  it('a provider cancelling a paid job always refunds in full', async () => {
    const refund = jest.spyOn(stripe.refunds, 'create').mockResolvedValue({ id: 're_p' } as any);
    const { provider, bookingId } = await paidBooking(1);
    await Booking.updateOne({ _id: bookingId }, { startsAt: new Date(Date.now() + 2 * 3_600_000) });

    const res = await setStatus(provider.token, bookingId, 'Cancelled', { reason: 'Sick' });
    expect(res.statusCode).toBe(200);
    expect(res.body.paymentStatus).toBe('refunded');
    expect(refund).toHaveBeenCalledWith({ payment_intent: `pi_${bookingId}` });
  });

  it('a late-cancelled manual payout is still due to the provider', async () => {
    jest.spyOn(stripe.refunds, 'create').mockResolvedValue({ id: 're_m' } as any);
    const { customer, bookingId } = await paidBooking(1);
    await Booking.updateOne({ _id: bookingId }, { startsAt: new Date(Date.now() + 2 * 3_600_000) });
    await setStatus(customer.token, bookingId, 'Cancelled');

    const admin = await makeAdmin();
    const payouts = await request(app).get('/api/admin/payouts').set(auth(admin.token));
    expect(payouts.body.total).toBe(36);
  });

  it('publishes the policy', async () => {
    const res = await request(app).get('/api/bookings/policy');
    expect(res.body).toEqual({ freeCancelHours: 24, lateCancelRefundPercent: 50, autoConfirmHours: 72 });
  });
});

describe('Customer confirmation', () => {
  it('jobs not confirmed within 72 hours are confirmed automatically', async () => {
    const provider = await setupProvider();
    const customer = await register('customer');
    const res = await request(app)
      .post('/api/bookings')
      .set(auth(customer.token))
      .send({ listingId: provider.listingId, date: dayPlus(1), time: '10:00', address: '1 Road' });
    const id = res.body._id;
    await Booking.updateOne({ _id: id }, { status: 'Paid', paidAt: new Date() });
    await setStatus(provider.token, id, 'Awaiting Confirmation');

    // Still waiting a day later...
    await Booking.updateOne({ _id: id }, { workDoneAt: new Date(Date.now() - 24 * 3_600_000) });
    let list = await request(app).get('/api/bookings').set(auth(customer.token));
    expect(list.body[0].status).toBe('Awaiting Confirmation');

    // ...confirmed after 3 days.
    await Booking.updateOne({ _id: id }, { workDoneAt: new Date(Date.now() - 73 * 3_600_000) });
    list = await request(app).get('/api/bookings').set(auth(provider.token));
    expect(list.body[0].status).toBe('Completed');
    expect(list.body[0].autoConfirmed).toBe(true);

    // The customer can now review it.
    const review = await request(app).post(`/api/bookings/${id}/review`).set(auth(customer.token)).send({ rating: 5, comment: 'Great' });
    expect(review.statusCode).toBe(201);
  });
});

describe('Phase B data migration', () => {
  it('fills in payment status and claims slots for open bookings', async () => {
    const { migrateBookingPayments } = await import('../src/data/setup');
    const provider = await setupProvider();
    const customer = await register('customer');
    const base = { customer: customer.id, provider: provider.providerId, address: '1 Road', price: 80, date: new Date(`${dayPlus(3)}T00:00:00Z`) };
    const refunded = await Booking.collection.insertOne({ ...base, time: '09:00', status: 'Cancelled', paidAt: new Date(), refundedAt: new Date() });
    const paid = await Booking.collection.insertOne({ ...base, time: '10:00', status: 'Paid', paidAt: new Date() });
    const open = await Booking.collection.insertOne({ ...base, time: '11:00', status: 'Pending' });

    await migrateBookingPayments();
    await migrateBookingPayments(); // runs once only

    expect(await Booking.findById(refunded.insertedId).lean()).toMatchObject({ paymentStatus: 'refunded', refundAmount: 80 });
    expect((await Booking.findById(paid.insertedId).lean())!.paymentStatus).toBe('paid');
    const pending = await Booking.findById(open.insertedId).lean();
    expect(pending).toMatchObject({ paymentStatus: 'unpaid', slotKey: `${provider.providerId}|${dayPlus(3)}|11:00` });

    // The migrated booking now blocks its slot.
    const slots = await request(app).get(`/api/listings/${provider.listingId}/slots?date=${dayPlus(3)}`);
    expect(slots.body.slots.find((s: any) => s.time === '11:00').available).toBe(false);
  });
});
