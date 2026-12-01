import request from 'supertest';
import { app } from '../src/index';
import { getStripe } from '../src/config/stripe';
import Booking from '../src/models/Booking';
import Payment from '../src/models/Payment';
import Provider from '../src/models/Provider';
import { register, createService, setupProvider, tomorrow, auth, makeAdmin } from './helpers';

const stripe = getStripe();

const sendWebhook = (type: string, object: Record<string, unknown>) => {
  const payload = JSON.stringify({ id: `evt_${Math.random()}`, object: 'event', type, data: { object } });
  const header = stripe.webhooks.generateTestHeaderString({ payload, secret: 'whsec_test_secret' });
  return request(app)
    .post('/api/payments/webhook')
    .set('Content-Type', 'application/json')
    .set('Stripe-Signature', header)
    .send(payload);
};

// Customer + provider + a booking for Plumbing at $80.
const setup = async () => {
  const service = await createService('Plumbing');
  const provider = await setupProvider('Plumbing', 80);
  const customer = await register('customer');
  const res = await request(app)
    .post('/api/bookings')
    .set(auth(customer.token))
    .send({ listingId: provider.listingId, date: tomorrow(), time: '10:00', address: '1 Road' });
  return { service, provider, customer, bookingId: res.body._id as string };
};

const setStatus = (token: string, id: string, status: string) =>
  request(app).patch(`/api/bookings/${id}/status`).set(auth(token)).send({ status });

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

describe('Reviews', () => {
  it('only allows one review, after the job is completed, and updates the rating', async () => {
    const { provider, customer, bookingId } = await setup();
    const review = (token = customer.token, body: object = { rating: 4, comment: 'Quick and tidy' }) =>
      request(app).post(`/api/bookings/${bookingId}/review`).set(auth(token)).send(body);

    expect((await review()).statusCode).toBe(409); // not completed yet

    await Booking.updateOne({ _id: bookingId }, { status: 'Completed' });
    expect((await review(customer.token, { rating: 9 })).statusCode).toBe(400);
    const stranger = await register('customer');
    expect((await review(stranger.token)).statusCode).toBe(404);

    expect((await review()).statusCode).toBe(201);
    expect((await review()).statusCode).toBe(409); // only once

    const profile = await Provider.findById(provider.providerId);
    expect(profile!.rating).toBe(4);
    expect(profile!.reviewCount).toBe(1);
    expect((await Booking.findById(bookingId))!.reviewed).toBe(true);

    const list = await request(app).get(`/api/providers/${provider.providerId}/reviews`);
    expect(list.body).toHaveLength(1);
    // Public reviews show a short name only, never the customer account.
    expect(list.body[0].customerName).toMatch(/^customer \d\.$/); // "customer 12" -> "customer 1."
    expect(list.body[0].customer).toBeUndefined();
  });

  it('provider can reply, admin can hide a review and the rating is recalculated', async () => {
    const { provider, customer, bookingId } = await setup();
    await Booking.updateOne({ _id: bookingId }, { status: 'Completed' });
    const { body: review } = await request(app)
      .post(`/api/bookings/${bookingId}/review`)
      .set(auth(customer.token))
      .send({ rating: 1, comment: 'rude words' });

    const otherProvider = await setupProvider('Plumbing');
    expect((await request(app).patch(`/api/reviews/${review._id}/reply`).set(auth(otherProvider.token)).send({ reply: 'x' })).statusCode).toBe(404);
    const reply = await request(app).patch(`/api/reviews/${review._id}/reply`).set(auth(provider.token)).send({ reply: 'Sorry to hear that' });
    expect(reply.body.reply).toBe('Sorry to hear that');

    const admin = await makeAdmin();
    await request(app).patch(`/api/reviews/${review._id}/visibility`).set(auth(admin.token)).send({ hidden: true });
    expect((await Provider.findById(provider.providerId))!.reviewCount).toBe(0);
    expect((await request(app).get(`/api/providers/${provider.providerId}/reviews`)).body).toHaveLength(0);
  });
});

describe('Notifications', () => {
  it('notifies the provider of a new request and the customer when accepted', async () => {
    const { provider, customer, bookingId } = await setup();

    const forProvider = await request(app).get('/api/notifications').set(auth(provider.token));
    expect(forProvider.body.unreadCount).toBe(1);
    expect(forProvider.body.notifications[0].type).toBe('booking_request');

    await setStatus(provider.token, bookingId, 'Accepted');
    const forCustomer = await request(app).get('/api/notifications').set(auth(customer.token));
    expect(forCustomer.body.notifications[0].type).toBe('booking_accepted');

    // Users can't mark someone else's notification as read.
    const id = forProvider.body.notifications[0]._id;
    await request(app).patch(`/api/notifications/${id}/read`).set(auth(customer.token));
    expect((await request(app).get('/api/notifications').set(auth(provider.token))).body.unreadCount).toBe(1);

    await request(app).patch('/api/notifications/read-all').set(auth(provider.token));
    expect((await request(app).get('/api/notifications').set(auth(provider.token))).body.unreadCount).toBe(0);
  });

  it('notifies the customer when a provider declines', async () => {
    const { provider, customer, bookingId } = await setup();
    await setStatus(provider.token, bookingId, 'Cancelled');
    const res = await request(app).get('/api/notifications').set(auth(customer.token));
    expect(res.body.notifications[0].title).toBe('Your request was declined');
  });
});

describe('Admin tools', () => {
  it('suspending a provider blocks login and hides them from customers', async () => {
    const { service, provider } = await setup();
    const admin = await makeAdmin();
    const suspend = (value: boolean) =>
      request(app).patch(`/api/admin/users/${provider.id}`).set(auth(admin.token)).send({ suspended: value });

    expect((await suspend(true)).statusCode).toBe(200);

    // Suspension also ends every session: the old login no longer works at all.
    expect((await request(app).get('/api/providers/me').set(auth(provider.token))).statusCode).toBe(401);
    expect((await request(app).get('/api/providers')).body).toHaveLength(0);
    expect((await request(app).get(`/api/services/${service._id}/providers`)).body).toHaveLength(0);
    expect((await request(app).get(`/api/providers/${provider.providerId}`)).statusCode).toBe(404);

    await suspend(false);
    expect((await request(app).get('/api/providers')).body).toHaveLength(1);
  });

  it('suspended users cannot log in', async () => {
    const customer = await register('customer');
    const admin = await makeAdmin();
    const users = await request(app).get('/api/admin/users?q=customer').set(auth(admin.token));
    const target = users.body.find((u: any) => u._id === customer.id);
    await request(app).patch(`/api/admin/users/${customer.id}`).set(auth(admin.token)).send({ suspended: true });

    const res = await request(app).post('/api/auth/login').send({ email: target.email, password: 'password123' });
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('SUSPENDED');
  });

  it('admins cannot be suspended, and only admins can use admin routes', async () => {
    const admin = await makeAdmin();
    const other = await makeAdmin();
    expect((await request(app).patch(`/api/admin/users/${other.id}`).set(auth(admin.token)).send({ suspended: true })).statusCode).toBe(400);
    const customer = await register('customer');
    expect((await request(app).get('/api/admin/bookings').set(auth(customer.token))).statusCode).toBe(403);
  });

  it('verifies providers and lists bookings', async () => {
    const { provider } = await setup();
    const admin = await makeAdmin();
    const res = await request(app).patch(`/api/admin/providers/${provider.providerId}`).set(auth(admin.token)).send({ verified: true });
    expect(res.body.verified).toBe(true);

    const users = await request(app).get('/api/admin/users?role=provider').set(auth(admin.token));
    expect(users.body[0].provider.verified).toBe(true);
    expect(users.body[0].password).toBeUndefined();

    const bookings = await request(app).get('/api/admin/bookings?status=Pending').set(auth(admin.token));
    expect(bookings.body.total).toBe(1);
    expect(bookings.body.bookings[0].provider.businessName).toBe('Fix-It Co');
  });
});

describe('Payouts', () => {
  it('manual payouts wait for the admin, who marks them paid', async () => {
    const { provider, customer, bookingId } = await setup();
    await setStatus(provider.token, bookingId, 'Accepted');
    await sendWebhook('checkout.session.completed', paidSession(bookingId, customer.id));

    let earnings = await request(app).get('/api/payments/me').set(auth(provider.token));
    expect(earnings.body.totals.pendingPayout).toBe(72);

    // Not due until the customer confirms the job.
    const admin = await makeAdmin();
    expect((await request(app).get('/api/admin/payouts').set(auth(admin.token))).body.total).toBe(0);
    await setStatus(provider.token, bookingId, 'Completed');
    await setStatus(customer.token, bookingId, 'Completed');

    const pending = await request(app).get('/api/admin/payouts').set(auth(admin.token));
    expect(pending.body.total).toBe(72);
    const paymentId = pending.body.payments[0]._id;

    const paid = await request(app).patch(`/api/admin/payments/${paymentId}/payout`).set(auth(admin.token)).send({ reference: 'bKash TX123' });
    expect(paid.body.payoutStatus).toBe('paid_out');
    expect((await request(app).patch(`/api/admin/payments/${paymentId}/payout`).set(auth(admin.token))).statusCode).toBe(409);

    earnings = await request(app).get('/api/payments/me').set(auth(provider.token));
    expect(earnings.body.totals.pendingPayout).toBe(0);
    expect(earnings.body.totals.earned).toBe(72);

    const notes = await request(app).get('/api/notifications').set(auth(provider.token));
    expect(notes.body.notifications.map((n: any) => n.type)).toEqual(
      expect.arrayContaining(['payout', 'booking_paid'])
    );
  });

  it('Stripe Connect: onboarding, automatic transfer with commission, and refunds', async () => {
    const { provider, customer, bookingId } = await setup();

    jest.spyOn(stripe.accounts, 'create').mockResolvedValue({ id: 'acct_test_1' } as any);
    jest.spyOn(stripe.accountLinks, 'create').mockResolvedValue({ url: 'https://connect.stripe.com/setup/x' } as any);
    const onboard = await request(app).post('/api/payments/connect/onboard').set(auth(provider.token));
    expect(onboard.body.url).toBe('https://connect.stripe.com/setup/x');
    expect((await Provider.findById(provider.providerId))!.stripeAccountId).toBe('acct_test_1');

    // Stripe tells us onboarding is complete.
    await sendWebhook('account.updated', { id: 'acct_test_1', object: 'account', charges_enabled: true, payouts_enabled: true });
    expect((await Provider.findById(provider.providerId))!.payoutsEnabled).toBe(true);

    // Public data never exposes the Stripe account.
    const publicProfile = await request(app).get(`/api/providers/${provider.providerId}`);
    expect(publicProfile.body.stripeAccountId).toBeUndefined();

    await setStatus(provider.token, bookingId, 'Accepted');
    const create = jest
      .spyOn(stripe.checkout.sessions, 'create')
      .mockResolvedValue({ id: 'cs_x', url: 'https://checkout.stripe.com/x' } as any);
    await request(app).post('/api/payments/checkout-booking').set(auth(customer.token)).send({ bookingId });
    const args = create.mock.calls[0]![0] as any;
    expect(args.payment_intent_data.application_fee_amount).toBe(800); // 10% of $80
    expect(args.payment_intent_data.transfer_data.destination).toBe('acct_test_1');
    expect(args.metadata.payoutMethod).toBe('connect');

    await sendWebhook('checkout.session.completed', paidSession(bookingId, customer.id, 'connect'));
    const payment = await Payment.findOne({ booking: bookingId });
    expect(payment!.payoutMethod).toBe('connect');
    expect(payment!.payoutStatus).toBe('transferred');

    // Admin cancel → refund also reverses the transfer and the fee.
    const refund = jest.spyOn(stripe.refunds, 'create').mockResolvedValue({ id: 're_1' } as any);
    const admin = await makeAdmin();
    await setStatus(admin.token, bookingId, 'Cancelled');
    expect(refund).toHaveBeenCalledWith({
      payment_intent: `pi_${bookingId}`,
      reverse_transfer: true,
      refund_application_fee: true,
    });
    const notes = await request(app).get('/api/notifications').set(auth(customer.token));
    expect(notes.body.notifications.map((n: any) => n.type)).toContain('refund');
  });
});
