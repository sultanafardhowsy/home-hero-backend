import request from 'supertest';
import { app } from '../src/index';
import { getStripe } from '../src/config/stripe';
import Booking from '../src/models/Booking';
import Payment from '../src/models/Payment';
import Provider from '../src/models/Provider';
import Listing from '../src/models/Listing';
import { register, createService, createListing, setupProvider, tomorrow, auth, makeAdmin } from './helpers';

const stripe = getStripe();
const WEBHOOK_SECRET = 'whsec_test_secret';

// Sends a correctly signed Stripe webhook event, exactly like Stripe would.
const sendWebhook = (type: string, object: Record<string, unknown>, id = `evt_${Math.random()}`) => {
  const payload = JSON.stringify({ id, object: 'event', type, data: { object } });
  const header = stripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET });
  return request(app)
    .post('/api/payments/webhook')
    .set('Content-Type', 'application/json')
    .set('Stripe-Signature', header)
    .send(payload);
};

const paidBookingSession = (bookingId: string, customerId: string, amountCents = 8000, id = 'cs_test_1') => ({
  id,
  object: 'checkout.session',
  mode: 'payment',
  payment_status: 'paid',
  status: 'complete',
  amount_total: amountCents,
  currency: 'usd',
  payment_intent: `pi_${id}`,
  metadata: { type: 'booking', bookingId, customerId },
});

const subscription = (providerId: string, status: string, id = 'sub_test_1', priceId = 'price_pro_test') => ({
  id,
  object: 'subscription',
  customer: 'cus_test_1',
  status,
  cancel_at_period_end: false,
  metadata: { providerId },
  items: { data: [{ current_period_end: Math.floor(Date.now() / 1000) + 30 * 86400, price: { id: priceId } }] },
});

describe('Booking payments', () => {
  let customer: { token: string; id: string };
  let provider: { token: string; id: string; providerId: string; listingId: string };
  let bookingId: string;

  beforeEach(async () => {
    const service = await createService('Plumbing');
    provider = await setupProvider('Plumbing', 80);
    customer = await register('customer');
    const res = await request(app)
      .post('/api/bookings')
      .set(auth(customer.token))
      .send({ listingId: provider.listingId, date: tomorrow(), time: '10:00', address: '1 Road' });
    bookingId = res.body._id;
  });

  const accept = () =>
    request(app).patch(`/api/bookings/${bookingId}/status`).set(auth(provider.token)).send({ status: 'Accepted' });

  const checkout = (token = customer.token) =>
    request(app).post('/api/payments/checkout-booking').set(auth(token)).send({ bookingId });

  it('cannot pay before the provider accepts', async () => {
    const res = await checkout();
    expect(res.statusCode).toBe(409);
  });

  it('creates a Stripe Checkout session with the server-side price', async () => {
    const create = jest
      .spyOn(stripe.checkout.sessions, 'create')
      .mockResolvedValue({ id: 'cs_test_1', url: 'https://checkout.stripe.com/x' } as any);
    await accept();

    const res = await checkout();
    expect(res.statusCode).toBe(200);
    expect(res.body.url).toBe('https://checkout.stripe.com/x');

    const args = create.mock.calls[0]![0] as any;
    expect(args.mode).toBe('payment');
    expect(args.line_items[0].price_data.unit_amount).toBe(8000);
    expect(args.metadata).toMatchObject({ type: 'booking', bookingId, customerId: customer.id });
    expect(args.success_url).toContain('http://localhost:3000/dashboard/customer');
  });

  it('only the booking customer can pay', async () => {
    await accept();
    const stranger = await register('customer');
    expect((await checkout(stranger.token)).statusCode).toBe(404);
    expect((await checkout(provider.token)).statusCode).toBe(403);
  });

  it('rejects webhooks with a bad signature', async () => {
    const res = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', 't=1,v1=bad')
      .send('{}');
    expect(res.statusCode).toBe(400);
  });

  it('webhook marks the booking Paid, splits the commission, and is idempotent', async () => {
    await accept();
    const session = paidBookingSession(bookingId, customer.id);

    expect((await sendWebhook('checkout.session.completed', session)).statusCode).toBe(200);
    expect((await sendWebhook('checkout.session.completed', session)).statusCode).toBe(200);

    const booking = await Booking.findById(bookingId);
    expect(booking!.status).toBe('Paid');
    expect(booking!.platformFee).toBe(8); // 10% of $80
    expect(booking!.providerEarnings).toBe(72);
    expect(await Payment.countDocuments({ type: 'booking' })).toBe(1);

    // Provider can now complete the job.
    const done = await request(app)
      .patch(`/api/bookings/${bookingId}/status`)
      .set(auth(provider.token))
      .send({ status: 'Completed' });
    expect(done.statusCode).toBe(200);

    const earnings = await request(app).get('/api/payments/me').set(auth(provider.token));
    expect(earnings.body.totals.earned).toBe(72);
  });

  it('refunds automatically if the booking was cancelled while paying', async () => {
    const refund = jest.spyOn(stripe.refunds, 'create').mockResolvedValue({ id: 're_1' } as any);
    await accept();
    await request(app).patch(`/api/bookings/${bookingId}/status`).set(auth(customer.token)).send({ status: 'Cancelled' });

    await sendWebhook('checkout.session.completed', paidBookingSession(bookingId, customer.id));

    expect(refund).toHaveBeenCalledWith({ payment_intent: 'pi_cs_test_1' });
    expect((await Booking.findById(bookingId))!.status).toBe('Cancelled');
    expect((await Payment.findOne({ stripeRef: 'cs_test_1' }))!.status).toBe('refunded');
  });

  it('refunds if the paid amount does not match the booking price', async () => {
    const refund = jest.spyOn(stripe.refunds, 'create').mockResolvedValue({ id: 're_2' } as any);
    await accept();
    await sendWebhook('checkout.session.completed', paidBookingSession(bookingId, customer.id, 100));
    expect(refund).toHaveBeenCalled();
    expect((await Booking.findById(bookingId))!.status).toBe('Accepted');
  });

  it('verify-session confirms payment without a webhook, for the owner only', async () => {
    await accept();
    jest
      .spyOn(stripe.checkout.sessions, 'retrieve')
      .mockResolvedValue(paidBookingSession(bookingId, customer.id) as any);

    const stranger = await register('customer');
    const denied = await request(app).post('/api/payments/verify-session').set(auth(stranger.token)).send({ sessionId: 'cs_test_1' });
    expect(denied.statusCode).toBe(404);

    const res = await request(app).post('/api/payments/verify-session').set(auth(customer.token)).send({ sessionId: 'cs_test_1' });
    expect(res.statusCode).toBe(200);
    expect(res.body.booking.status).toBe('Paid');
  });

  it('admin cancelling a paid booking refunds the customer', async () => {
    const refund = jest.spyOn(stripe.refunds, 'create').mockResolvedValue({ id: 're_3' } as any);
    await accept();
    await sendWebhook('checkout.session.completed', paidBookingSession(bookingId, customer.id));
    const admin = await makeAdmin();

    // Once the provider is on the way, the customer can no longer cancel.
    await request(app).patch(`/api/bookings/${bookingId}/status`).set(auth(provider.token)).send({ status: 'On the Way' });
    const blocked = await request(app).patch(`/api/bookings/${bookingId}/status`).set(auth(customer.token)).send({ status: 'Cancelled' });
    expect(blocked.statusCode).toBe(409);

    const res = await request(app).patch(`/api/bookings/${bookingId}/status`).set(auth(admin.token)).send({ status: 'Cancelled' });
    expect(res.statusCode).toBe(200);
    expect(refund).toHaveBeenCalledWith({ payment_intent: 'pi_cs_test_1' });
    expect((await Payment.findOne({ stripeRef: 'cs_test_1' }))!.status).toBe('refunded');
  });

  it('admin stats show commission as platform revenue', async () => {
    await accept();
    await sendWebhook('checkout.session.completed', paidBookingSession(bookingId, customer.id));
    const admin = await makeAdmin();
    const res = await request(app).get('/api/admin/stats').set(auth(admin.token));
    expect(res.body.grossBookingValue).toBe(80);
    expect(res.body.commissionRevenue).toBe(8);
    expect(res.body.providerEarnings).toBe(72);
    expect(res.body.totalRevenue).toBe(8);
  });
});

describe('Plan subscriptions', () => {
  it('provider starts a subscription checkout with the server-side price', async () => {
    const provider = await setupProvider('Plumbing');
    jest.spyOn(stripe.customers, 'create').mockResolvedValue({ id: 'cus_test_1' } as any);
    const create = jest
      .spyOn(stripe.checkout.sessions, 'create')
      .mockResolvedValue({ id: 'cs_sub_1', url: 'https://checkout.stripe.com/sub' } as any);

    const res = await request(app)
      .post('/api/payments/create-checkout-session')
      .set(auth(provider.token))
      .send({ plan: 'pro', priceId: 'price_hacked', providerId: 'someone_else' });

    expect(res.statusCode).toBe(200);
    const args = create.mock.calls[0]![0] as any;
    expect(args.mode).toBe('subscription');
    expect(args.customer).toBe('cus_test_1');
    expect(args.line_items[0].price).toBe('price_pro_test');
    expect(args.subscription_data.metadata.providerId).toBe(provider.providerId);
    expect(args.subscription_data.metadata.plan).toBe('pro');
    expect((await Provider.findById(provider.providerId))!.stripeCustomerId).toBe('cus_test_1');
  });

  it('uses the Business price for the Business plan and rejects free or unknown plans', async () => {
    const provider = await setupProvider('Plumbing');
    jest.spyOn(stripe.customers, 'create').mockResolvedValue({ id: 'cus_test_2' } as any);
    const create = jest.spyOn(stripe.checkout.sessions, 'create').mockResolvedValue({ id: 'cs_b', url: 'https://x' } as any);
    const checkout = (plan: string) => request(app).post('/api/payments/create-checkout-session').set(auth(provider.token)).send({ plan });

    expect((await checkout('free')).statusCode).toBe(400);
    expect((await checkout('platinum')).statusCode).toBe(400);
    expect((await checkout('business')).statusCode).toBe(200);
    expect((create.mock.calls[0]![0] as any).line_items[0].price).toBe('price_business_test');
  });

  it('prevents a second subscription', async () => {
    const provider = await setupProvider('Plumbing');
    await sendWebhook('customer.subscription.created', subscription(provider.providerId, 'active'));
    const res = await request(app).post('/api/payments/create-checkout-session').set(auth(provider.token)).send({ plan: 'business' });
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('ALREADY_SUBSCRIBED');
  });

  it('customers cannot subscribe', async () => {
    const customer = await register('customer');
    const res = await request(app).post('/api/payments/create-checkout-session').set(auth(customer.token));
    expect(res.statusCode).toBe(403);
  });

  it('subscription webhooks upgrade, downgrade and restore services (never deleting them)', async () => {
    const provider = await setupProvider('Plumbing');
    const active = () => Listing.countDocuments({ provider: provider.providerId, status: 'active' });

    // Free plan: a second published service needs an upgrade.
    const second = await createListing(provider.token, 'Electrical');
    expect(second.statusCode).toBe(403);
    expect(second.body.code).toBe('UPGRADE_REQUIRED');

    await sendWebhook('customer.subscription.created', subscription(provider.providerId, 'active'));
    let profile = await Provider.findById(provider.providerId);
    expect(profile!.plan).toBe('pro');
    expect(profile!.stripeCustomerId).toBe('cus_test_1');
    expect((await createListing(provider.token, 'Electrical')).statusCode).toBe(201);
    expect((await createListing(provider.token, 'Painting')).statusCode).toBe(201);
    expect(await active()).toBe(3);

    // Payment retries still keep the plan on.
    await sendWebhook('customer.subscription.updated', subscription(provider.providerId, 'past_due'));
    expect((await Provider.findById(provider.providerId))!.plan).toBe('pro');

    // Subscription ends: back to free, extra services paused but kept.
    await sendWebhook('customer.subscription.deleted', subscription(provider.providerId, 'canceled'));
    profile = await Provider.findById(provider.providerId);
    expect(profile!.plan).toBe('free');
    expect(await active()).toBe(1);
    expect(await Listing.countDocuments({ provider: provider.providerId, status: 'paused', pausedReason: 'plan_limit' })).toBe(2);
    expect(await Listing.countDocuments({ provider: provider.providerId })).toBe(3);

    // Re-subscribing restores them.
    await sendWebhook('customer.subscription.created', subscription(provider.providerId, 'active', 'sub_test_2'));
    expect((await Provider.findById(provider.providerId))!.plan).toBe('pro');
    expect(await active()).toBe(3);
  });

  it('Pro allows 5 active services; Business is unlimited', async () => {
    const provider = await setupProvider('Plumbing');
    await sendWebhook('customer.subscription.created', subscription(provider.providerId, 'active'));
    for (const key of ['Electrical', 'Painting', 'Cleaning', 'Roofing']) {
      expect((await createListing(provider.token, key)).statusCode).toBe(201);
    }
    expect((await createListing(provider.token, 'Carpentry')).statusCode).toBe(403);

    // Changing to Business (e.g. via the billing portal) lifts the limit.
    await sendWebhook('customer.subscription.updated', subscription(provider.providerId, 'active', 'sub_test_1', 'price_business_test'));
    expect((await Provider.findById(provider.providerId))!.plan).toBe('business');
    expect((await createListing(provider.token, 'Carpentry')).statusCode).toBe(201);
  });

  it('records paid invoices as subscription revenue', async () => {
    const provider = await setupProvider('Plumbing');
    await Provider.updateOne({ _id: provider.providerId }, { stripeCustomerId: 'cus_test_1' });
    const invoice = { id: 'in_1', object: 'invoice', customer: 'cus_test_1', amount_paid: 999, currency: 'usd' };

    await sendWebhook('invoice.paid', invoice);
    await sendWebhook('invoice.paid', invoice); // duplicate delivery

    const admin = await makeAdmin();
    const res = await request(app).get('/api/admin/stats').set(auth(admin.token));
    expect(res.body.subscriptionRevenue).toBe(9.99);
    expect(res.body.totalRevenue).toBe(9.99);
  });
});
