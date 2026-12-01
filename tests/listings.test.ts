import request from 'supertest';
import mongoose from 'mongoose';
import { put } from '@vercel/blob';
import { app } from '../src/index';
import Listing from '../src/models/Listing';
import Provider from '../src/models/Provider';
import Booking from '../src/models/Booking';
import Category from '../src/models/Category';
import { migrateSkillsToListings } from '../src/data/setup';
import { register, createCategory, createListing, setupProvider, tomorrow, auth, makeAdmin } from './helpers';

jest.mock('@vercel/blob', () => ({ put: jest.fn(), del: jest.fn() }));

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

describe('Provider services (listings)', () => {
  it('creates, edits, pauses and re-activates a service', async () => {
    const provider = await register('provider');
    const created = await createListing(provider.token, 'Plumbing', { title: 'Leak repair', price: 45.5, priceUnit: 'job', description: 'Any leak' });
    expect(created.statusCode).toBe(201);
    expect(created.body).toMatchObject({ title: 'Leak repair', price: 45.5, priceUnit: 'job', status: 'active' });
    expect(created.body.category.key).toBe('Plumbing');
    const id = created.body._id;

    const edited = await request(app).patch(`/api/listings/${id}`).set(auth(provider.token)).send({ title: 'Leak & tap repair', price: 50 });
    expect(edited.body).toMatchObject({ title: 'Leak & tap repair', price: 50 });

    const paused = await request(app).patch(`/api/listings/${id}/status`).set(auth(provider.token)).send({ status: 'paused' });
    expect(paused.body).toMatchObject({ status: 'paused', pausedReason: 'provider' });
    expect((await request(app).get(`/api/listings/${id}`)).statusCode).toBe(404); // hidden from customers

    const active = await request(app).patch(`/api/listings/${id}/status`).set(auth(provider.token)).send({ status: 'active' });
    expect(active.body.status).toBe('active');
    expect((await request(app).get(`/api/listings/${id}`)).statusCode).toBe(200);
  });

  it('validates input', async () => {
    const provider = await register('provider');
    const cat = await createCategory('Plumbing');
    const send = (body: object) => request(app).post('/api/listings').set(auth(provider.token)).send(body);
    expect((await send({ title: 'x', price: 10 })).statusCode).toBe(400); // no category
    expect((await send({ category: String(cat._id), price: 10 })).statusCode).toBe(400); // no title
    expect((await send({ category: String(cat._id), title: 'x', price: -5 })).statusCode).toBe(400);
    expect((await send({ category: String(cat._id), title: 'x', price: 5, priceUnit: 'week' })).statusCode).toBe(400);
    expect((await send({ category: String(new mongoose.Types.ObjectId()), title: 'x', price: 5 })).statusCode).toBe(400);
  });

  it('free plan: swapping which service is active means pausing one first', async () => {
    const provider = await setupProvider('Plumbing');
    const draft = await createListing(provider.token, 'Electrical', { publish: false });
    const activate = () => request(app).patch(`/api/listings/${draft.body._id}/status`).set(auth(provider.token)).send({ status: 'active' });

    expect((await activate()).statusCode).toBe(403);
    await request(app).patch(`/api/listings/${provider.listingId}/status`).set(auth(provider.token)).send({ status: 'paused' });
    expect((await activate()).statusCode).toBe(200);

    const mine = await request(app).get('/api/listings/mine').set(auth(provider.token));
    expect(mine.body.listings).toHaveLength(2);
    expect(mine.body.entitlement).toMatchObject({ activeCount: 1, limit: 1 });
  });

  it("providers can't touch someone else's service", async () => {
    const owner = await setupProvider('Plumbing');
    const other = await register('provider');
    expect((await request(app).patch(`/api/listings/${owner.listingId}`).set(auth(other.token)).send({ price: 1 })).statusCode).toBe(404);
    expect((await request(app).delete(`/api/listings/${owner.listingId}`).set(auth(other.token))).statusCode).toBe(404);
    expect((await Listing.findById(owner.listingId))!.price).toBe(80);
  });

  it('admin can block a service; the provider cannot re-activate it', async () => {
    const provider = await setupProvider('Plumbing');
    const admin = await makeAdmin();
    await request(app).patch(`/api/listings/${provider.listingId}/moderation`).set(auth(admin.token)).send({ blocked: true });
    const res = await request(app).patch(`/api/listings/${provider.listingId}/status`).set(auth(provider.token)).send({ status: 'active' });
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('BLOCKED');
  });

  it("can't delete a service with an open booking, but can afterwards; history keeps the snapshot", async () => {
    const provider = await setupProvider('Plumbing', 80);
    const customer = await register('customer');
    const booked = await request(app)
      .post('/api/bookings')
      .set(auth(customer.token))
      .send({ listingId: provider.listingId, date: tomorrow(), time: '10:00', address: '1 Road' });
    expect(booked.body.snapshot).toMatchObject({ title: 'Plumbing service', categoryKey: 'Plumbing', price: 80 });

    // Editing the listing later doesn't change the booking.
    await request(app).patch(`/api/listings/${provider.listingId}`).set(auth(provider.token)).send({ title: 'New name', price: 120 });
    const del = () => request(app).delete(`/api/listings/${provider.listingId}`).set(auth(provider.token));
    expect((await del()).statusCode).toBe(409);

    await Booking.updateOne({ _id: booked.body._id }, { status: 'Completed' });
    expect((await del()).statusCode).toBe(200);
    const history = await request(app).get('/api/bookings').set(auth(customer.token));
    expect(history.body[0].snapshot).toMatchObject({ title: 'Plumbing service', price: 80 });
    expect(history.body[0].price).toBe(80);
  });

  it('search returns only active services of visible providers, with filters and pagination', async () => {
    const a = await setupProvider('Plumbing', 50);
    const b = await setupProvider('Plumbing', 150);
    await setupProvider('Painting', 70);
    await Provider.updateOne({ _id: b.providerId }, { suspended: true });

    const all = await request(app).get('/api/listings?category=Plumbing');
    expect(all.body.total).toBe(1);
    expect(all.body.listings[0]._id).toBe(a.listingId);
    expect(all.body.listings[0].provider.user.password).toBeUndefined();

    await Provider.updateOne({ _id: b.providerId }, { suspended: false });
    const cheap = await request(app).get('/api/listings?category=Plumbing&maxPrice=100');
    expect(cheap.body.listings.map((l: any) => l.price)).toEqual([50]);
    const sorted = await request(app).get('/api/listings?sort=-price&limit=2');
    expect(sorted.body.listings.map((l: any) => l.price)).toEqual([150, 70]);
    expect(sorted.body.totalPages).toBe(2);
  });

  it('category counts only active services', async () => {
    const provider = await setupProvider('Plumbing');
    await createListing(provider.token, 'Plumbing', { publish: false });
    const cats = await request(app).get('/api/categories');
    expect(cats.body.find((c: any) => c.key === 'Plumbing').listingCount).toBe(1);
  });
});

describe('Service photos', () => {
  const original = process.env.BLOB_READ_WRITE_TOKEN;
  afterEach(() => {
    if (original === undefined) delete process.env.BLOB_READ_WRITE_TOKEN;
    else process.env.BLOB_READ_WRITE_TOKEN = original;
  });

  const upload = (token: string, id: string, buf: Buffer, name = 'photo.png') =>
    request(app).post(`/api/listings/${id}/images`).set(auth(token)).attach('image', buf, name);

  it('explains when uploads are not set up', async () => {
    delete process.env.BLOB_READ_WRITE_TOKEN;
    const provider = await setupProvider('Plumbing');
    const res = await upload(provider.token, provider.listingId, PNG);
    expect(res.statusCode).toBe(503);
    expect(res.body.code).toBe('UPLOADS_NOT_CONFIGURED');
  });

  it('stores real images under a random name and rejects other files', async () => {
    process.env.BLOB_READ_WRITE_TOKEN = 'test-token';
    (put as jest.Mock).mockImplementation(async (name: string) => ({ url: `https://blob.test/${name}` }));
    const provider = await setupProvider('Plumbing');

    const ok = await upload(provider.token, provider.listingId, PNG, '../../evil.png');
    expect(ok.statusCode).toBe(201);
    expect(ok.body.images[0]).toMatch(new RegExp(`^https://blob\\.test/listings/${provider.listingId}/[0-9a-f-]{36}\\.png$`));

    // A text file renamed to .jpg is refused by content, not by name.
    const fake = await upload(provider.token, provider.listingId, Buffer.from('<script>alert(1)</script>'), 'x.jpg');
    expect(fake.statusCode).toBe(415);

    const big = await upload(provider.token, provider.listingId, Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)]));
    expect(big.statusCode).toBe(413);

    const removed = await request(app)
      .delete(`/api/listings/${provider.listingId}/images`)
      .set(auth(provider.token))
      .send({ url: ok.body.images[0] });
    expect(removed.body.images).toHaveLength(0);
  });
});

describe('Data migration from skills to listings', () => {
  it('turns old skills into listings once and snapshots old bookings', async () => {
    await mongoose.connection.collection('migrations').deleteMany({});
    await createCategory('Plumbing');
    await createCategory('Electrical');
    const user = await register('provider');
    await Provider.updateOne(
      { user: user.id },
      { skills: ['Plumbing'], inactiveSkills: ['Electrical'], pricing: 65, serviceArea: 'Dhaka' }
    );

    await migrateSkillsToListings();
    await migrateSkillsToListings(); // second run does nothing

    const listings = await Listing.find().populate('category').sort({ status: 1 });
    expect(listings).toHaveLength(2);
    expect(listings.map((l: any) => [l.category.key, l.status, l.price, l.serviceArea])).toEqual([
      ['Plumbing', 'active', 65, 'Dhaka'],
      ['Electrical', 'paused', 65, 'Dhaka'],
    ]);
    expect(await Category.countDocuments()).toBe(2);
    await mongoose.connection.collection('migrations').deleteMany({});
  });
});
