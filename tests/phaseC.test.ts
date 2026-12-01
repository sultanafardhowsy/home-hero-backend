import request from 'supertest';
import { app } from '../src/index';
import Booking from '../src/models/Booking';
import Provider from '../src/models/Provider';
import Review from '../src/models/Review';
import Category from '../src/models/Category';
import { register, setupProvider, createListing, auth } from './helpers';
import { shortName } from '../src/controllers/reviewController';

const search = (query: string) => request(app).get(`/api/listings?${query}`);
const titles = (res: request.Response) => res.body.listings.map((l: any) => l.title);

describe('Search', () => {
  // Three providers: a cheap one in Gulshan, a verified top-rated one in Dhanmondi,
  // and an unavailable one that must never show up.
  const seed = async () => {
    await Category.updateOne({ key: 'Plumbing' }, { $set: { nameBn: 'প্লাম্বিং' } }, { upsert: true });
    const a = await setupProvider('Plumbing', 20);
    await request(app).patch(`/api/listings/${a.listingId}`).set(auth(a.token)).send({ title: 'Kitchen sink repair', serviceArea: 'Gulshan' });
    const b = await setupProvider('Plumbing', 60);
    await request(app).patch(`/api/listings/${b.listingId}`).set(auth(b.token)).send({ title: 'Bathroom pipe fitting' });
    await Provider.updateOne({ _id: b.providerId }, { businessName: 'Dhaka Pipe Masters', serviceArea: 'Dhanmondi', verified: true, rating: 4.9, reviewCount: 12 });
    const c = await setupProvider('Plumbing', 10);
    await request(app).patch(`/api/listings/${c.listingId}`).set(auth(c.token)).send({ title: 'Cheap sink fix' });
    await Provider.updateOne({ _id: c.providerId }, { availability: false });
    return { a, b, c };
  };

  it('matches part of a title, a category name in Bangla, or a business name', async () => {
    await seed();
    expect(titles(await search('q=sink'))).toEqual(['Kitchen sink repair']);
    expect(titles(await search('q=KITCH'))).toEqual(['Kitchen sink repair']);
    expect((await search(`q=${encodeURIComponent('প্লাম্বিং')}`)).body.total).toBe(2);
    expect(titles(await search('q=pipe%20masters'))).toEqual(['Bathroom pipe fitting']);
  });

  it('filters by area (service or provider area), price and verified providers', async () => {
    await seed();
    expect(titles(await search('area=gulshan'))).toEqual(['Kitchen sink repair']);
    expect(titles(await search('area=dhanmondi'))).toEqual(['Bathroom pipe fitting']);
    expect(titles(await search('maxPrice=30'))).toEqual(['Kitchen sink repair']);
    expect(titles(await search('minPrice=30'))).toEqual(['Bathroom pipe fitting']);
    expect(titles(await search('verified=1'))).toEqual(['Bathroom pipe fitting']);
  });

  it('sorts by rating across pages, and by price', async () => {
    await seed();
    const page1 = await search('sort=rating&limit=1&page=1');
    expect(titles(page1)).toEqual(['Bathroom pipe fitting']);
    expect(page1.body.totalPages).toBe(2);
    expect(titles(await search('sort=rating&limit=1&page=2'))).toEqual(['Kitchen sink repair']);
    expect(titles(await search('sort=price'))).toEqual(['Kitchen sink repair', 'Bathroom pipe fitting']);
    expect(titles(await search('sort=-price'))).toEqual(['Bathroom pipe fitting', 'Kitchen sink repair']);
    // Search results never leak private provider data.
    const p = (await search('')).body.listings[0].provider;
    expect(p.stripeAccountId).toBeUndefined();
    expect(p.user.email).toBeUndefined();
  });

  it('treats special characters as plain text', async () => {
    await seed();
    const res = await search('q=' + encodeURIComponent('.*(['));
    expect(res.statusCode).toBe(200);
    expect(res.body.total).toBe(0);
  });
});

describe('Public pages', () => {
  // A completed, reviewed booking on a provider's service.
  const reviewed = async () => {
    const provider = await setupProvider('Plumbing', 40);
    const customer = await register('customer', 'Karim Hossain');
    const date = new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10);
    const res = await request(app)
      .post('/api/bookings')
      .set(auth(customer.token))
      .send({ listingId: provider.listingId, date, time: '10:00', address: '1 Road' });
    await Booking.updateOne({ _id: res.body._id }, { status: 'Completed' });
    const review = await request(app).post(`/api/bookings/${res.body._id}/review`).set(auth(customer.token)).send({ rating: 4, comment: 'Quick and tidy' });
    expect(review.statusCode).toBe(201);
    return { provider, customer, bookingId: res.body._id as string };
  };

  it('service pages list their own reviews with a short customer name', async () => {
    const { provider } = await reviewed();
    const res = await request(app).get(`/api/listings/${provider.listingId}/reviews`);
    expect(res.body.count).toBe(1);
    expect(res.body.average).toBe(4);
    expect(res.body.reviews[0]).toMatchObject({ rating: 4, comment: 'Quick and tidy', serviceTitle: 'Plumbing service' });
    expect(res.body.reviews[0].customerName).toMatch(/^Karim Hossain \d+$|^Karim \d\.$/);
    expect(res.body.reviews[0].customer).toBeUndefined();

    // Another service of the same provider has no reviews yet.
    const other = await createListing(provider.token, 'Electrical', { publish: false });
    expect((await request(app).get(`/api/listings/${other.body._id}/reviews`)).body.count).toBe(0);
  });

  it('provider pages show services and completed jobs but no email', async () => {
    const { provider } = await reviewed();
    const res = await request(app).get(`/api/providers/${provider.providerId}`);
    expect(res.statusCode).toBe(200);
    expect(res.body.listings).toHaveLength(1);
    expect(res.body.completedJobs).toBe(1);
    expect(res.body.user.name).toBeTruthy();
    expect(res.body.user.email).toBeUndefined();
    expect(res.body.stripeCustomerId).toBeUndefined();
  });

  it('the sitemap lists active services and providers that have them', async () => {
    const a = await setupProvider();
    const b = await setupProvider();
    await Provider.updateOne({ _id: b.providerId }, { suspended: true });
    const res = await request(app).get('/api/listings/sitemap');
    expect(res.body.listings.map((l: any) => l.id)).toEqual([a.listingId]);
    expect(res.body.providers.map((p: any) => p.id)).toEqual([a.providerId]);
  });

  it('links reviews written before this change to their service', async () => {
    const { provider } = await reviewed();
    await Review.updateMany({}, { $unset: { listing: '' } });
    const { migrateReviewListings } = await import('../src/data/setup');
    await migrateReviewListings();
    expect((await request(app).get(`/api/listings/${provider.listingId}/reviews`)).body.count).toBe(1);
  });

  it('shortens names for public reviews', () => {
    expect(shortName('Karim Hossain')).toBe('Karim H.');
    expect(shortName('Rahim')).toBe('Rahim');
    expect(shortName('  ')).toBe('Customer');
    expect(shortName('আব্দুল করিম')).toBe('আব্দুল ক.');
  });
});
