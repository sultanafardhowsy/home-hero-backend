// Phase G extras: saved services, booking receipts and provider insights.
import { Request, Response } from 'express';
import mongoose from 'mongoose';
import Favorite from '../models/Favorite';
import Listing from '../models/Listing';
import Provider from '../models/Provider';
import Booking from '../models/Booking';
import Payment from '../models/Payment';
import Review from '../models/Review';
import { getUser } from '../middleware/authMiddleware';
import { VISIBLE_PROVIDER } from '../services/visibility';

const MAX_FAVORITES = 200;
const PUBLIC_PROVIDER_FIELDS = 'businessName rating reviewCount serviceArea plan verified user';

// ---------------- saved services ----------------

// GET /api/favorites  (customer) — saved services that are still available
export const getFavorites = async (req: Request, res: Response): Promise<void> => {
  const favs = await Favorite.find({ user: getUser(req)._id }).sort({ createdAt: -1 }).limit(MAX_FAVORITES).lean();
  const visible = await Provider.find(VISIBLE_PROVIDER).distinct('_id');
  const listings = await Listing.find({ _id: { $in: favs.map((f) => f.listing) }, status: 'active', provider: { $in: visible } })
    .populate({ path: 'provider', select: PUBLIC_PROVIDER_FIELDS, populate: { path: 'user', select: 'name' } })
    .populate('category', 'key name nameBn icon')
    .lean();
  const byId = new Map(listings.map((l) => [String(l._id), l]));
  // Keep the order they were saved in; skip services that were removed or paused.
  res.json(favs.map((f) => byId.get(String(f.listing))).filter(Boolean));
};

// GET /api/favorites/ids  (customer) — just the ids, to show filled hearts
export const getFavoriteIds = async (req: Request, res: Response): Promise<void> => {
  const ids = await Favorite.find({ user: getUser(req)._id }).distinct('listing');
  res.json(ids.map(String));
};

// POST /api/favorites/:listingId  (customer)
export const addFavorite = async (req: Request, res: Response): Promise<void> => {
  const user = getUser(req);
  if (!mongoose.isValidObjectId(req.params.listingId)) {
    res.status(400).json({ message: 'Invalid service id' });
    return;
  }
  if (!(await Listing.exists({ _id: req.params.listingId, status: 'active' }))) {
    res.status(404).json({ message: 'Service not found' });
    return;
  }
  if ((await Favorite.countDocuments({ user: user._id })) >= MAX_FAVORITES) {
    res.status(409).json({ message: `You can save up to ${MAX_FAVORITES} services` });
    return;
  }
  await Favorite.updateOne(
    { user: user._id, listing: String(req.params.listingId) },
    { $setOnInsert: { user: user._id, listing: String(req.params.listingId) } },
    { upsert: true }
  );
  res.status(201).json({ saved: true });
};

// DELETE /api/favorites/:listingId  (customer)
export const removeFavorite = async (req: Request, res: Response): Promise<void> => {
  if (!mongoose.isValidObjectId(req.params.listingId)) {
    res.status(400).json({ message: 'Invalid service id' });
    return;
  }
  await Favorite.deleteOne({ user: getUser(req)._id, listing: String(req.params.listingId) });
  res.json({ saved: false });
};

// ---------------- receipts ----------------

/** "HH-20261205-1A2B3C": readable, stable per booking. */
const receiptNumber = (booking: { _id: unknown; paidAt?: Date | null }) =>
  `HH-${new Date(booking.paidAt || Date.now()).toISOString().slice(0, 10).replace(/-/g, '')}-${String(booking._id).slice(-6).toUpperCase()}`;

// GET /api/bookings/:id/receipt  (the booking's customer or provider, or an admin)
export const getReceipt = async (req: Request, res: Response): Promise<void> => {
  const user = getUser(req);
  if (!mongoose.isValidObjectId(req.params.id)) {
    res.status(400).json({ message: 'Invalid booking id' });
    return;
  }
  const booking = await Booking.findById(req.params.id)
    .populate('customer', 'name email phone')
    .populate({ path: 'provider', select: 'businessName serviceArea user', populate: { path: 'user', select: 'name' } })
    .lean();
  if (!booking) {
    res.status(404).json({ message: 'Booking not found' });
    return;
  }
  const customer = booking.customer as any;
  const provider = booking.provider as any;
  let viewer: 'customer' | 'provider' | 'admin' | null = null;
  if (user.role === 'admin') viewer = 'admin';
  else if (String(customer?._id) === String(user._id)) viewer = 'customer';
  else if (user.role === 'provider' && String(provider?.user?._id) === String(user._id)) viewer = 'provider';
  if (!viewer) {
    res.status(404).json({ message: 'Booking not found' });
    return;
  }
  if (!booking.paidAt) {
    res.status(409).json({ code: 'NOT_PAID', message: 'A receipt is available once the booking is paid' });
    return;
  }
  const payment = await Payment.findOne({ booking: booking._id, type: 'booking' }).lean();
  const amount = payment?.amount ?? booking.price;
  const refunded = payment?.refundedAmount ?? booking.refundAmount ?? 0;

  res.json({
    number: receiptNumber(booking),
    viewer,
    paidAt: booking.paidAt,
    status: booking.status,
    paymentStatus: booking.paymentStatus,
    service: {
      title: booking.snapshot?.title || 'Home service',
      category: booking.snapshot?.categoryName || null,
      price: booking.snapshot?.price ?? booking.price,
      priceUnit: booking.snapshot?.priceUnit || 'job',
    },
    date: booking.date,
    time: booking.time,
    address: booking.address,
    customer: { name: customer?.name, email: customer?.email },
    provider: { businessName: provider?.businessName, serviceArea: provider?.serviceArea ?? null },
    amount,
    refunded,
    total: Math.round((amount - refunded) * 100) / 100,
    currency: (payment?.currency || 'usd').toUpperCase(),
    // Only the provider (and admins) see the platform fee and their share.
    ...(viewer !== 'customer'
      ? { platformFee: payment?.platformFee ?? booking.platformFee ?? 0, providerEarnings: payment?.providerAmount ?? booking.providerEarnings ?? 0 }
      : {}),
  });
};

// ---------------- provider insights ----------------

const monthKey = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;

// GET /api/providers/me/insights?months=6  (provider)
export const getProviderInsights = async (req: Request, res: Response): Promise<void> => {
  const provider = await Provider.findOne({ user: getUser(req)._id }).select('_id rating reviewCount').lean();
  if (!provider) {
    res.status(404).json({ message: 'Provider profile not found' });
    return;
  }
  const months = Math.min(12, Math.max(1, Math.floor(Number(req.query.months)) || 6));
  const now = new Date();
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (months - 1), 1));
  const keys = Array.from({ length: months }, (_, k) => monthKey(new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + k, 1))));

  const [bookings, payments, reviews] = await Promise.all([
    Booking.find({ provider: provider._id, createdAt: { $gte: start } })
      .select('status statusHistory listing snapshot.title createdAt completedAt cancelledBy paidAt')
      .lean(),
    Payment.find({ provider: provider._id, type: 'booking', status: { $in: ['succeeded', 'partially_refunded'] }, createdAt: { $gte: start } })
      .select('providerAmount createdAt')
      .lean(),
    Review.find({ provider: provider._id, hidden: { $ne: true }, createdAt: { $gte: start } }).select('rating createdAt').lean(),
  ]);

  const series = new Map(keys.map((k) => [k, { month: k, requests: 0, completed: 0, earnings: 0, ratingSum: 0, ratings: 0 }]));
  for (const b of bookings) {
    const m = series.get(monthKey(new Date((b as any).createdAt)));
    if (m) m.requests++;
    if (b.status === 'Completed' && b.completedAt) {
      const c = series.get(monthKey(new Date(b.completedAt)));
      if (c) c.completed++;
    }
  }
  for (const p of payments) {
    const m = series.get(monthKey(new Date((p as any).createdAt)));
    if (m) m.earnings += p.providerAmount || 0;
  }
  for (const r of reviews) {
    const m = series.get(monthKey(new Date((r as any).createdAt)));
    if (m) {
      m.ratingSum += r.rating;
      m.ratings++;
    }
  }

  // How the provider answered requests: accepted at some point vs. declined while pending.
  const answered = bookings.filter((b) => (b.statusHistory || []).some((h: any) => h.status === 'Accepted') || (b.status === 'Cancelled' && b.cancelledBy === 'provider' && !b.paidAt));
  const accepted = answered.filter((b) => (b.statusHistory || []).some((h: any) => h.status === 'Accepted')).length;

  const byService = new Map<string, { title: string; bookings: number; completed: number }>();
  for (const b of bookings) {
    const key = String(b.listing || b.snapshot?.title || 'other');
    const s = byService.get(key) || { title: b.snapshot?.title || 'Service', bookings: 0, completed: 0 };
    s.bookings++;
    if (b.status === 'Completed') s.completed++;
    byService.set(key, s);
  }

  const round = (n: number) => Math.round(n * 100) / 100;
  res.json({
    months: [...series.values()].map((m) => ({
      month: m.month,
      requests: m.requests,
      completed: m.completed,
      earnings: round(m.earnings),
      rating: m.ratings ? Math.round((m.ratingSum / m.ratings) * 10) / 10 : null,
    })),
    totals: {
      requests: bookings.length,
      completed: bookings.filter((b) => b.status === 'Completed').length,
      earnings: round(payments.reduce((s, p) => s + (p.providerAmount || 0), 0)),
      acceptanceRate: answered.length ? Math.round((accepted / answered.length) * 100) : null,
      cancelledByCustomer: bookings.filter((b) => b.status === 'Cancelled' && b.cancelledBy === 'customer').length,
      rating: provider.rating || 0,
      reviewCount: provider.reviewCount || 0,
    },
    topServices: [...byService.values()].sort((a, b) => b.bookings - a.bookings).slice(0, 5),
  });
};
