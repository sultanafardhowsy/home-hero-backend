import request from 'supertest';
import { put, get } from '@vercel/blob';
import { Readable } from 'stream';
import { app } from '../src/index';
import { getStripe } from '../src/config/stripe';
import Booking from '../src/models/Booking';
import Provider from '../src/models/Provider';
import Listing from '../src/models/Listing';
import Payment from '../src/models/Payment';
import AuditLog from '../src/models/AuditLog';
import Notification from '../src/models/Notification';
import { register, setupProvider, createListing, auth, makeAdmin } from './helpers';

jest.mock('@vercel/blob', () => ({ put: jest.fn(), del: jest.fn(), get: jest.fn() }));
const stripe = getStripe();

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const day = (n: number) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);

beforeEach(() => {
  process.env.BLOB_STORE_ID = 'store_test';
  process.env.BLOB_ACCESS = 'private';
  (put as jest.Mock).mockResolvedValue({ url: 'https://blob.example/x' });
});
afterEach(() => {
  delete process.env.BLOB_STORE_ID;
  delete process.env.BLOB_ACCESS;
});

describe('Provider approval', () => {
  // A new provider (not approved) with one published service.
  const newProvider = async () => {
    const p = await register('provider', 'New Pro', false);
    await request(app).patch('/api/providers/me').set(auth(p.token)).send({ businessName: 'Fresh Fixers' });
    const listing = await createListing(p.token, 'Plumbing');
    const profile = await Provider.findOne({ user: p.id });
    return { ...p, providerId: String(profile!._id), listingId: String(listing.body._id) };
  };
  const upload = (token: string, kind = 'national_id', file = PNG, name = 'id.png') =>
    request(app).post('/api/providers/me/documents').set(auth(token)).field('kind', kind).attach('file', file, name);

  it('hides a new provider until an admin approves them', async () => {
    const p = await newProvider();
    const customer = await register('customer');
    expect((await request(app).get(`/api/listings?category=Plumbing`)).body.total).toBe(0);
    expect((await request(app).get(`/api/listings/${p.listingId}`)).statusCode).toBe(404);
    expect((await request(app).get(`/api/providers/${p.providerId}`)).statusCode).toBe(404);
    const booking = await request(app)
      .post('/api/bookings')
      .set(auth(customer.token))
      .send({ listingId: p.listingId, date: day(3), time: '10:00', address: '1 Road' });
    expect(booking.statusCode).toBe(404);
    expect((await request(app).get('/api/providers/me').set(auth(p.token))).body.approvalStatus).toBe('draft');
  });

  it('documents are private, checked, and required before submitting', async () => {
    const p = await newProvider();
    expect((await request(app).post('/api/providers/me/submit').set(auth(p.token))).body.code).toBe('ID_REQUIRED');

    const bad = await upload(p.token, 'national_id', Buffer.from('MZ fake program'), 'id.exe');
    expect(bad.statusCode).toBe(415);
    expect((await upload(p.token, 'passport')).statusCode).toBe(400);

    const ok = await upload(p.token);
    expect(ok.statusCode).toBe(201);
    expect(ok.body.documents).toHaveLength(1);
    expect(ok.body.documents[0].path).toBeUndefined(); // storage location never leaves the server
    const [path, , opts] = (put as jest.Mock).mock.calls[0];
    expect(path).toMatch(new RegExp(`^documents/${p.providerId}/[0-9a-f-]{36}\\.png$`));
    expect(opts.access).toBe('private');

    // Without a private store, documents are refused rather than stored publicly.
    process.env.BLOB_ACCESS = 'public';
    expect((await upload(p.token)).body.code).toBe('DOCUMENTS_NOT_CONFIGURED');
  });

  it('only the provider and admins can view a document', async () => {
    const p = await newProvider();
    const docId = (await upload(p.token)).body.documents[0]._id;
    (get as jest.Mock).mockImplementation(async () => ({
      statusCode: 200,
      stream: Readable.toWeb(Readable.from([PNG])),
      blob: { contentType: 'image/png' },
    }));
    const url = `/api/providers/${p.providerId}/documents/${docId}`;
    const stranger = await register('customer');
    const other = await setupProvider();
    const admin = await makeAdmin();

    expect((await request(app).get(url)).statusCode).toBe(401);
    expect((await request(app).get(url).set(auth(stranger.token))).statusCode).toBe(404);
    expect((await request(app).get(url).set(auth(other.token))).statusCode).toBe(404);
    const own = await request(app).get(url).set(auth(p.token));
    expect(own.statusCode).toBe(200);
    expect(own.headers['cache-control']).toBe('private, no-store');
    expect((await request(app).get(url).set(auth(admin.token))).statusCode).toBe(200);
    expect(await AuditLog.countDocuments({ action: 'provider.document.view' })).toBe(1);
  });

  it('admin rejects with a note, provider fixes and resubmits, admin approves once', async () => {
    const p = await newProvider();
    const admin = await makeAdmin();
    await upload(p.token);
    const sent = await request(app).post('/api/providers/me/submit').set(auth(p.token));
    expect(sent.body.approvalStatus).toBe('pending');
    // Admins are told; documents can't change while under review.
    expect(await Notification.countDocuments({ user: admin.id, type: 'approval' })).toBe(1);
    expect((await upload(p.token)).statusCode).toBe(409);

    const queue = await request(app).get('/api/admin/approvals').set(auth(admin.token));
    expect(queue.body.map((x: any) => x.businessName)).toEqual(['Fresh Fixers']);
    expect(queue.body[0].user.email).toBeTruthy();
    expect(queue.body[0].documents[0].path).toBeUndefined();

    const decide = (body: object) => request(app).patch(`/api/admin/providers/${p.providerId}/approval`).set(auth(admin.token)).send(body);
    expect((await decide({ decision: 'reject' })).statusCode).toBe(400); // needs a reason
    const rejected = await decide({ decision: 'reject', note: 'The ID photo is blurry' });
    expect(rejected.body).toMatchObject({ approvalStatus: 'rejected', approvalNote: 'The ID photo is blurry' });

    await upload(p.token);
    await request(app).post('/api/providers/me/submit').set(auth(p.token));
    const approved = await decide({ decision: 'approve' });
    expect(approved.body).toMatchObject({ approvalStatus: 'approved', verified: true, approvalNote: null });
    expect((await decide({ decision: 'reject', note: 'x' })).statusCode).toBe(409); // approval is once

    expect((await request(app).get('/api/listings?category=Plumbing')).body.total).toBe(1);
    const log = await AuditLog.find().sort({ createdAt: 1 }).lean();
    expect(log.map((e) => e.action)).toEqual(['provider.reject', 'provider.approve']);
    expect(log[0]!.details).toEqual({ note: 'The ID photo is blurry' });
  });

  it('existing providers are approved by the migration', async () => {
    const p = await register('provider', 'Old Pro', false);
    await Provider.collection.updateOne({ user: new (require('mongoose').Types.ObjectId)(p.id) }, { $unset: { approvalStatus: '' } });
    const { migrateProviderApprovals } = await import('../src/data/setup');
    await migrateProviderApprovals();
    expect((await Provider.findOne({ user: p.id }))!.approvalStatus).toBe('approved');
  });
});

describe('Disputes', () => {
  // A paid booking that the provider has marked done.
  const doneJob = async (payoutMethod: 'manual' | 'connect' = 'manual') => {
    const provider = await setupProvider('Plumbing', 80);
    const customer = await register('customer');
    const res = await request(app)
      .post('/api/bookings')
      .set(auth(customer.token))
      .send({ listingId: provider.listingId, date: day(2), time: '10:00', address: '1 Road' });
    const id = res.body._id as string;
    await Booking.updateOne({ _id: id }, { status: 'Awaiting Confirmation', paidAt: new Date(), paymentStatus: 'paid', workDoneAt: new Date() });
    await Payment.create({
      type: 'booking', booking: id, customer: customer.id, provider: provider.providerId, amount: 80,
      platformFee: 8, providerAmount: 72, stripeRef: `cs_${id}`, paymentIntentId: `pi_${id}`, payoutMethod, payoutStatus: 'pending',
    });
    return { provider, customer, id };
  };
  const report = (token: string, id: string, body: object = { reason: 'poor_quality', description: 'The sink still leaks badly.' }) =>
    request(app).post(`/api/bookings/${id}/dispute`).set(auth(token)).send(body);

  it('customer reports a problem; auto-confirm and payout stop', async () => {
    const { provider, customer, id } = await doneJob();
    expect((await report(customer.token, id, { reason: 'bad', description: 'xxxxxxxxxxxx' })).statusCode).toBe(400);
    expect((await report(customer.token, id, { reason: 'other', description: 'short' })).statusCode).toBe(400);
    expect((await report(provider.token, id)).statusCode).toBe(403);

    const opened = await report(customer.token, id);
    expect(opened.statusCode).toBe(201);
    expect((await report(customer.token, id)).statusCode).toBe(409);
    expect((await Booking.findById(id))!.status).toBe('Disputed');

    // Days later it is still disputed (not auto-confirmed) and not due for payout.
    await Booking.updateOne({ _id: id }, { workDoneAt: new Date(Date.now() - 10 * 86400_000) });
    const list = await request(app).get('/api/bookings').set(auth(customer.token));
    expect(list.body[0].status).toBe('Disputed');
    const admin = await makeAdmin();
    expect((await request(app).get('/api/admin/payouts').set(auth(admin.token))).body.total).toBe(0);
    // Admins can't bypass the dispute with a plain cancel.
    expect((await request(app).patch(`/api/bookings/${id}/status`).set(auth(admin.token)).send({ status: 'Cancelled' })).statusCode).toBe(409);
    // Nor can the customer confirm it now.
    expect((await request(app).patch(`/api/bookings/${id}/status`).set(auth(customer.token)).send({ status: 'Completed' })).statusCode).toBe(409);
  });

  it('a no-show can be reported only after the start time', async () => {
    const provider = await setupProvider();
    const customer = await register('customer');
    const res = await request(app)
      .post('/api/bookings')
      .set(auth(customer.token))
      .send({ listingId: provider.listingId, date: day(2), time: '10:00', address: '1 Road' });
    await Booking.updateOne({ _id: res.body._id }, { status: 'Paid', paidAt: new Date() });
    const body = { reason: 'no_show', description: 'Nobody came to the house.' };
    expect((await report(customer.token, res.body._id, body)).body.code).toBe('CANNOT_DISPUTE');
    await Booking.updateOne({ _id: res.body._id }, { startsAt: new Date(Date.now() - 3_600_000) });
    expect((await report(customer.token, res.body._id, body)).statusCode).toBe(201);
  });

  it('provider responds; admin releases the payment to the provider', async () => {
    const { provider, customer, id } = await doneJob();
    await report(customer.token, id);
    const resp = await request(app).patch(`/api/bookings/${id}/dispute/response`).set(auth(provider.token)).send({ response: 'I fixed it; the leak is a different pipe.' });
    expect(resp.body.providerResponse).toContain('different pipe');
    expect((await request(app).get(`/api/bookings/${id}/dispute`).set(auth(customer.token))).body.providerResponse).toBeTruthy();
    const stranger = await register('customer');
    expect((await request(app).get(`/api/bookings/${id}/dispute`).set(auth(stranger.token))).statusCode).toBe(404);

    const admin = await makeAdmin();
    const open = await request(app).get('/api/admin/disputes').set(auth(admin.token));
    expect(open.body).toHaveLength(1);
    const disputeId = open.body[0]._id;
    const resolve = (body: object) => request(app).patch(`/api/admin/disputes/${disputeId}/resolve`).set(auth(admin.token)).send(body);
    expect((await resolve({ outcome: 'release' })).statusCode).toBe(400); // needs a note
    const done = await resolve({ outcome: 'release', note: 'Photos show the job was done.' });
    expect(done.body).toMatchObject({ status: 'resolved', outcome: 'release' });
    expect((await resolve({ outcome: 'refund', note: 'again' })).statusCode).toBe(409);

    expect((await Booking.findById(id))!.status).toBe('Completed');
    expect((await request(app).get('/api/admin/payouts').set(auth(admin.token))).body.total).toBe(72);
    expect(await AuditLog.countDocuments({ action: 'dispute.resolve' })).toBe(1);
  });

  it('admin refunds part of the payment; the provider keeps the rest of their share', async () => {
    const refund = jest.spyOn(stripe.refunds, 'create').mockResolvedValue({ id: 're_d' } as any);
    const { customer, id } = await doneJob();
    await report(customer.token, id);
    const admin = await makeAdmin();
    const disputeId = (await request(app).get('/api/admin/disputes').set(auth(admin.token))).body[0]._id;
    const res = await request(app)
      .patch(`/api/admin/disputes/${disputeId}/resolve`)
      .set(auth(admin.token))
      .send({ outcome: 'refund', refundPercent: 50, note: 'Half the job was done.' });
    expect(res.statusCode).toBe(200);
    expect(refund).toHaveBeenCalledWith({ payment_intent: `pi_${id}`, amount: 4000 });
    const booking = await Booking.findById(id);
    expect(booking).toMatchObject({ status: 'Cancelled', paymentStatus: 'partially_refunded', refundAmount: 40 });
    expect((await request(app).get('/api/admin/payouts').set(auth(admin.token))).body.total).toBe(36);
  });
});

describe('Admin catalog, settings and audit log', () => {
  it('changing a plan limit pauses extra services right away', async () => {
    const provider = await setupProvider();
    await Provider.updateOne({ _id: provider.providerId }, { plan: 'pro' });
    await createListing(provider.token, 'Electrical');
    await createListing(provider.token, 'Cleaning');
    expect(await Listing.countDocuments({ provider: provider.providerId, status: 'active' })).toBe(3);

    const admin = await makeAdmin();
    const bad = await request(app).patch('/api/admin/plans/pro').set(auth(admin.token)).send({ serviceLimit: 0 });
    expect(bad.statusCode).toBe(400);
    expect((await request(app).patch('/api/admin/plans/free').set(auth(admin.token)).send({ isActive: false })).statusCode).toBe(400);
    expect((await request(app).patch('/api/admin/plans/pro').set(auth(admin.token)).send({ stripePriceId: 'nope' })).statusCode).toBe(400);

    const res = await request(app).patch('/api/admin/plans/pro').set(auth(admin.token)).send({ serviceLimit: 2, priceMonthly: 12.5 });
    expect(res.body).toMatchObject({ serviceLimit: 2, priceMonthly: 12.5, providersAdjusted: 1 });
    expect(await Listing.countDocuments({ provider: provider.providerId, status: 'active' })).toBe(2);
    expect((await request(app).get('/api/plans')).body.find((p: any) => p.key === 'pro').serviceLimit).toBe(2);

    const all = await request(app).get('/api/admin/plans').set(auth(admin.token));
    expect(all.body.find((p: any) => p.key === 'pro').stripePriceId).toBe('price_pro_test');
    expect((await request(app).get('/api/admin/plans').set(auth(provider.token))).statusCode).toBe(403);
  });

  it('settings change the commission and refund policy, with validation', async () => {
    const admin = await makeAdmin();
    const s = await request(app).get('/api/admin/settings').set(auth(admin.token));
    expect(s.body.values).toEqual({ commissionPercent: 10, freeCancelHours: 24, lateCancelRefundPercent: 50, autoConfirmHours: 72 });

    const set = (body: object) => request(app).patch('/api/admin/settings').set(auth(admin.token)).send(body);
    expect((await set({ commissionPercent: 80 })).statusCode).toBe(400);
    expect((await set({ freeCancelHours: 1.5 })).statusCode).toBe(400);
    expect((await set({ hacked: 1 })).statusCode).toBe(400);
    const ok = await set({ commissionPercent: 15, freeCancelHours: 48 });
    expect(ok.body.values).toMatchObject({ commissionPercent: 15, freeCancelHours: 48 });
    expect((await request(app).get('/api/bookings/policy')).body.freeCancelHours).toBe(48);

    const { splitBookingAmount } = await import('../src/services/paymentService');
    expect(splitBookingAmount(10000)).toEqual({ platformFee: 15, providerAmount: 85 });

    const log = await request(app).get('/api/admin/audit').set(auth(admin.token));
    expect(log.body.entries[0]).toMatchObject({ action: 'settings.update', actorName: expect.any(String) });
    expect(log.body.entries[0].details.before).toEqual({ commissionPercent: 10, freeCancelHours: 24 });
  });

  it('the commission agreed at checkout is used even if it changes before payment', async () => {
    const { applyBookingCheckout } = await import('../src/services/paymentService');
    const provider = await setupProvider('Plumbing', 80);
    const customer = await register('customer');
    const res = await request(app)
      .post('/api/bookings')
      .set(auth(customer.token))
      .send({ listingId: provider.listingId, date: day(3), time: '10:00', address: '1 Road' });
    await Booking.updateOne({ _id: res.body._id }, { status: 'Accepted' });
    const admin = await makeAdmin();
    await request(app).patch('/api/admin/settings').set(auth(admin.token)).send({ commissionPercent: 20 });
    await applyBookingCheckout({
      id: 'cs_agreed', payment_status: 'paid', amount_total: 8000, currency: 'usd', payment_intent: 'pi_agreed',
      metadata: { type: 'booking', bookingId: res.body._id, customerId: customer.id, payoutMethod: 'manual', commissionPercent: '10' },
    } as any);
    expect(await Booking.findById(res.body._id)).toMatchObject({ platformFee: 8, providerEarnings: 72 });
  });

  it('records admin actions such as suspending a user and hiding a category', async () => {
    const admin = await makeAdmin();
    const user = await register('customer', 'Spammer');
    await request(app).patch(`/api/admin/users/${user.id}`).set(auth(admin.token)).send({ suspended: true });
    const cats = await request(app).get('/api/admin/categories').set(auth(admin.token));
    const cat = cats.body[0] || (await request(app).post('/api/categories').set(auth(admin.token)).send({ name: 'Roofing' })).body;
    await request(app).patch(`/api/categories/${cat._id}`).set(auth(admin.token)).send({ isActive: false });

    const log = await request(app).get('/api/admin/audit').set(auth(admin.token));
    const actions = log.body.entries.map((e: any) => e.action);
    expect(actions).toEqual(expect.arrayContaining(['user.suspend', 'category.update']));
    const filtered = await request(app).get('/api/admin/audit?action=user.').set(auth(admin.token));
    expect(filtered.body.entries.every((e: any) => e.action.startsWith('user.'))).toBe(true);
    // Hidden categories still show for admins.
    expect((await request(app).get('/api/admin/categories').set(auth(admin.token))).body.some((c: any) => c.isActive === false)).toBe(true);
  });
});

describe('Admin stats after a partial refund', () => {
  it('counts only the money that was kept', async () => {
    const refund = jest.spyOn(stripe.refunds, 'create').mockResolvedValue({ id: 're_s' } as any);
    const provider = await setupProvider('Plumbing', 80);
    const customer = await register('customer');
    const res = await request(app)
      .post('/api/bookings')
      .set(auth(customer.token))
      .send({ listingId: provider.listingId, date: day(1), time: '10:00', address: '1 Road' });
    await Booking.updateOne({ _id: res.body._id }, { status: 'Paid', paidAt: new Date(), startsAt: new Date(Date.now() + 3_600_000) });
    await Payment.create({
      type: 'booking', booking: res.body._id, customer: customer.id, provider: provider.providerId, amount: 80,
      platformFee: 8, providerAmount: 72, stripeRef: 'cs_stats', paymentIntentId: 'pi_stats', payoutMethod: 'manual', payoutStatus: 'pending',
    });
    await request(app).patch(`/api/bookings/${res.body._id}/status`).set(auth(customer.token)).send({ status: 'Cancelled' });
    expect(refund).toHaveBeenCalled();
    const admin = await makeAdmin();
    const stats = await request(app).get('/api/admin/stats').set(auth(admin.token));
    expect(stats.body).toMatchObject({ grossBookingValue: 40, commissionRevenue: 4, providerEarnings: 36 });
  });
});

describe('Verified badge', () => {
  it('can only be given to approved providers, and the users list shows approval', async () => {
    const admin = await makeAdmin();
    const fresh = await register('provider', 'Unapproved', false);
    const freshProfile = await Provider.findOne({ user: fresh.id });
    const res = await request(app).patch(`/api/admin/providers/${freshProfile!._id}`).set(auth(admin.token)).send({ verified: true });
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('NOT_APPROVED');

    const approved = await setupProvider();
    const ok = await request(app).patch(`/api/admin/providers/${approved.providerId}`).set(auth(admin.token)).send({ verified: true });
    expect(ok.body.verified).toBe(true);

    const users = await request(app).get('/api/admin/users?role=provider').set(auth(admin.token));
    const statuses = users.body.map((u: any) => u.provider.approvalStatus).sort();
    expect(statuses).toEqual(['approved', 'draft']);
  });
});
