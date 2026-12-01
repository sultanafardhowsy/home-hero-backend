import { Request, Response } from 'express';
import mongoose from 'mongoose';
import Listing from '../models/Listing';
import { getDaySlots, localToday, parseDateOnly } from '../services/scheduleService';
import Category from '../models/Category';
import Provider from '../models/Provider';
import Booking from '../models/Booking';
import { getUser } from '../middleware/authMiddleware';
import { activateListing, EntitlementError, getEntitlement } from '../services/entitlementService';
import { deleteImage, ImageUploadError, uploadImage } from '../services/imageService';
import { escapeRegex } from './providerController';
import Review from '../models/Review';
import { VISIBLE_PROVIDER, isVisibleProvider } from '../services/visibility';
import { publicReview } from './reviewController';
import { audit } from '../services/auditService';

const PUBLIC_PROVIDER_FIELDS = 'businessName rating reviewCount serviceArea plan verified availability user';
const OPEN_BOOKING_STATUSES = ['Pending', 'Accepted', 'Paid', 'On the Way', 'In Progress', 'Awaiting Confirmation', 'Disputed'] as const;

const myProvider = (req: Request) => Provider.findOne({ user: getUser(req)._id });

const sendEntitlementError = (res: Response, err: EntitlementError) =>
  res.status(403).json({ code: err.code, message: err.message, limit: err.limit });

/** Validates and normalises the editable fields; returns an error message or the values. */
const readFields = async (body: any, partial: boolean) => {
  const out: Record<string, unknown> = {};
  if (!partial || body.category !== undefined) {
    if (!mongoose.isValidObjectId(body.category)) return { error: 'Choose a category' };
    if (!(await Category.exists({ _id: body.category, isActive: true }))) return { error: 'Category not found' };
    out.category = body.category;
  }
  if (!partial || body.title !== undefined) {
    const title = String(body.title ?? '').trim();
    if (!title) return { error: 'Title is required' };
    out.title = title.slice(0, 100);
  }
  if (!partial || body.price !== undefined) {
    const price = Number(body.price);
    if (!Number.isFinite(price) || price < 0 || price > 100000) return { error: 'Price must be a positive number' };
    out.price = Math.round(price * 100) / 100;
  }
  if (body.priceUnit !== undefined) {
    if (!['hour', 'job'].includes(body.priceUnit)) return { error: 'Price unit must be hour or job' };
    out.priceUnit = body.priceUnit;
  }
  if (body.description !== undefined) out.description = String(body.description).slice(0, 2000);
  if (body.serviceArea !== undefined) out.serviceArea = String(body.serviceArea).slice(0, 120);
  return { values: out };
};

// ---------------- public ----------------

// GET /api/listings?category=<id|key>&q=&area=&minPrice=&maxPrice=&verified=1
//                   &sort=rating|price|-price|newest&page=&limit=
// q matches (part of) a service title or description, a category name (English or
// Bangla) or a business name. area matches the service's area, or the provider's
// area when the service has none.
export const searchListings = async (req: Request, res: Response): Promise<void> => {
  const { category, q, area, minPrice, maxPrice, sort, verified } = req.query;
  const page = Math.max(1, Math.floor(Number(req.query.page)) || 1);
  const limit = Math.min(50, Math.max(1, Math.floor(Number(req.query.limit)) || 20));
  const empty = () => res.json({ listings: [], page, totalPages: 0, total: 0 });

  const and: Record<string, any>[] = [{ status: 'active' }];
  if (category) {
    const cat = mongoose.isValidObjectId(category)
      ? await Category.findById(category).select('_id')
      : await Category.findOne({ key: new RegExp(`^${escapeRegex(String(category))}$`, 'i') }).select('_id');
    if (!cat) return void empty();
    and.push({ category: cat._id });
  }

  // Only providers who are visible and taking jobs (optionally verified ones only).
  const providerFilter: Record<string, any> = { ...VISIBLE_PROVIDER, availability: true };
  if (verified === '1' || verified === 'true') providerFilter.verified = true;
  const visible = await Provider.find(providerFilter).select('_id businessName serviceArea').lean();
  and.push({ provider: { $in: visible.map((p) => p._id) } });

  const text = String(q ?? '').trim().slice(0, 100);
  if (text) {
    const rx = new RegExp(escapeRegex(text), 'i');
    const cats = await Category.find({ $or: [{ name: rx }, { nameBn: rx }, { key: rx }] }).distinct('_id');
    const byName = visible.filter((p) => rx.test(p.businessName || '')).map((p) => p._id);
    and.push({ $or: [{ title: rx }, { description: rx }, { category: { $in: cats } }, { provider: { $in: byName } }] });
  }
  const place = String(area ?? '').trim().slice(0, 60);
  if (place) {
    const rx = new RegExp(escapeRegex(place), 'i');
    const inArea = visible.filter((p) => rx.test(p.serviceArea || '')).map((p) => p._id);
    and.push({ $or: [{ serviceArea: rx }, { serviceArea: { $in: [null, ''] }, provider: { $in: inArea } }] });
  }
  const min = Number(minPrice);
  const max = Number(maxPrice);
  if (minPrice && Number.isFinite(min)) and.push({ price: { $gte: min } });
  if (maxPrice && Number.isFinite(max)) and.push({ price: { $lte: max } });
  const filter = { $and: and };

  // Best rated (the default) sorts by the provider's rating across all pages.
  const sortStage: Record<string, 1 | -1> =
    sort === 'price'
      ? { price: 1, _id: 1 }
      : sort === '-price'
        ? { price: -1, _id: 1 }
        : sort === 'newest'
          ? { createdAt: -1, _id: 1 }
          : { _rating: -1, _reviews: -1, activatedAt: -1, _id: 1 };

  const [total, rows] = await Promise.all([
    Listing.countDocuments(filter),
    Listing.aggregate([
      { $match: filter },
      { $lookup: { from: 'providers', localField: 'provider', foreignField: '_id', as: '_p' } },
      {
        $set: {
          _rating: { $ifNull: [{ $first: '$_p.rating' }, 0] },
          _reviews: { $ifNull: [{ $first: '$_p.reviewCount' }, 0] },
        },
      },
      { $sort: sortStage },
      { $skip: (page - 1) * limit },
      { $limit: limit },
      { $project: { _p: 0, _rating: 0, _reviews: 0 } },
    ]),
  ]);
  const listings = await Listing.populate(rows, [
    { path: 'provider', select: PUBLIC_PROVIDER_FIELDS, populate: { path: 'user', select: 'name' } },
    { path: 'category', select: 'key name nameBn icon' },
  ]);
  res.json({ listings, page, totalPages: Math.ceil(total / limit), total });
};

// GET /api/listings/:id/reviews  (public) — reviews of this service plus the average
export const getListingReviews = async (req: Request, res: Response): Promise<void> => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    res.status(400).json({ message: 'Invalid service id' });
    return;
  }
  const reviews = await Review.find({ listing: String(req.params.id), hidden: { $ne: true } })
    .sort({ createdAt: -1 })
    .limit(50)
    .populate('customer', 'name')
    .lean();
  const count = reviews.length;
  const average = count ? Math.round((reviews.reduce((s, r) => s + r.rating, 0) / count) * 10) / 10 : 0;
  res.json({ count, average, reviews: reviews.map(publicReview) });
};

// GET /api/listings/sitemap  (public) — what search engines should index
export const getSitemapEntries = async (_req: Request, res: Response): Promise<void> => {
  const visible = await Provider.find(VISIBLE_PROVIDER).select('_id updatedAt').lean();
  const listings = await Listing.find({ status: 'active', provider: { $in: visible.map((p) => p._id) } })
    .select('_id provider updatedAt')
    .limit(5000)
    .lean();
  const withListings = new Set(listings.map((l) => String(l.provider)));
  res.json({
    listings: listings.map((l) => ({ id: l._id, updatedAt: l.updatedAt })),
    providers: visible.filter((p) => withListings.has(String(p._id))).map((p) => ({ id: p._id, updatedAt: p.updatedAt })),
  });
};

// GET /api/listings/:id  (public; only active listings of visible providers)
export const getListing = async (req: Request, res: Response): Promise<void> => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    res.status(400).json({ message: 'Invalid service id' });
    return;
  }
  const listing = await Listing.findOne({ _id: req.params.id, status: 'active' })
    .populate({ path: 'provider', select: PUBLIC_PROVIDER_FIELDS + ' bio experience suspended approvalStatus', populate: { path: 'user', select: 'name' } })
    .populate('category', 'key name nameBn icon')
    .lean();
  const provider = listing?.provider as any;
  if (!listing || !isVisibleProvider(provider)) {
    res.status(404).json({ message: 'Service not found' });
    return;
  }
  delete provider.suspended;
  delete provider.approvalStatus;
  res.json(listing);
};

// GET /api/listings/:id/slots?date=YYYY-MM-DD  — the provider's free times that day
export const getListingSlots = async (req: Request, res: Response): Promise<void> => {
  const date = parseDateOnly(req.query.date);
  if (!mongoose.isValidObjectId(req.params.id) || !date) {
    res.status(400).json({ message: 'Choose a date' });
    return;
  }
  const listing = await Listing.findOne({ _id: req.params.id, status: 'active' }).select('provider').lean();
  const provider = listing && (await Provider.findById(listing.provider).select('workingHours availability suspended approvalStatus').lean());
  if (!listing || !provider || !isVisibleProvider(provider)) {
    res.status(404).json({ message: 'Service not found' });
    return;
  }
  if (date < localToday() || !provider.availability) {
    res.json({ date, slots: [] });
    return;
  }
  res.json({ date, slots: await getDaySlots(provider as any, date) });
};

// ---------------- provider ----------------

// GET /api/listings/mine  — all of my listings plus my plan usage
export const getMyListings = async (req: Request, res: Response): Promise<void> => {
  const provider = await myProvider(req);
  if (!provider) {
    res.status(404).json({ message: 'Provider profile not found' });
    return;
  }
  const [listings, entitlement] = await Promise.all([
    Listing.find({ provider: provider._id }).populate('category', 'key name nameBn icon').sort({ status: 1, activatedAt: -1, createdAt: -1 }),
    getEntitlement(provider),
  ]);
  res.json({ listings, entitlement });
};

// POST /api/listings  { category, title, description, price, priceUnit, serviceArea, publish? }
// Publishing counts toward the plan limit; with publish:false it's saved as a draft.
export const createListing = async (req: Request, res: Response): Promise<void> => {
  const provider = await myProvider(req);
  if (!provider) {
    res.status(404).json({ message: 'Provider profile not found' });
    return;
  }
  const { values, error } = await readFields(req.body, false);
  if (error) {
    res.status(400).json({ message: error });
    return;
  }
  const publish = req.body.publish !== false;
  if (publish) {
    const ent = await getEntitlement(provider);
    if (!ent.canActivateMore) {
      sendEntitlementError(res, new EntitlementError(ent.limit));
      return;
    }
  }
  if ((await Listing.countDocuments({ provider: provider._id })) >= 50) {
    res.status(409).json({ message: 'You can have at most 50 services' });
    return;
  }

  const fields = values as Record<string, unknown>;
  const listing = await Listing.create({
    ...fields,
    serviceArea: (fields.serviceArea as string | undefined) ?? provider.serviceArea ?? null,
    provider: provider._id,
    status: 'draft',
  } as any);
  if (publish) {
    try {
      await activateListing(listing._id, provider);
    } catch (err) {
      // Lost a race with another activation: keep it as a draft and tell the provider.
      if (err instanceof EntitlementError) {
        sendEntitlementError(res, err);
        return;
      }
      throw err;
    }
  }
  res.status(201).json(await Listing.findById(listing._id).populate('category', 'key name nameBn icon'));
};

const loadOwnListing = async (req: Request, res: Response) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    res.status(400).json({ message: 'Invalid service id' });
    return null;
  }
  const provider = await myProvider(req);
  const listing = provider ? await Listing.findOne({ _id: req.params.id, provider: provider._id }) : null;
  if (!provider || !listing) {
    res.status(404).json({ message: 'Service not found' });
    return null;
  }
  return { provider, listing };
};

// PATCH /api/listings/:id  — edit details (status changes go through /status)
export const updateListing = async (req: Request, res: Response): Promise<void> => {
  const found = await loadOwnListing(req, res);
  if (!found) return;
  const { values, error } = await readFields(req.body, true);
  if (error) {
    res.status(400).json({ message: error });
    return;
  }
  Object.assign(found.listing, values);
  await found.listing.save();
  res.json(await found.listing.populate('category', 'key name nameBn icon'));
};

// PATCH /api/listings/:id/status  { status: 'active' | 'paused' }
export const setListingStatus = async (req: Request, res: Response): Promise<void> => {
  const found = await loadOwnListing(req, res);
  if (!found) return;
  const { provider, listing } = found;
  const to = req.body.status;

  if (listing.status === 'blocked') {
    res.status(403).json({ code: 'BLOCKED', message: 'This service was blocked by an admin. Contact support.' });
    return;
  }
  if (to === 'paused') {
    listing.status = 'paused';
    listing.pausedReason = 'provider';
    await listing.save();
  } else if (to === 'active') {
    if (listing.status !== 'active') {
      try {
        await activateListing(listing._id, provider);
      } catch (err) {
        if (err instanceof EntitlementError) {
          sendEntitlementError(res, err);
          return;
        }
        throw err;
      }
    }
  } else {
    res.status(400).json({ message: 'Status must be active or paused' });
    return;
  }
  res.json(await Listing.findById(listing._id).populate('category', 'key name nameBn icon'));
};

// DELETE /api/listings/:id — only when no booking for it is still open (history keeps a snapshot)
export const deleteListing = async (req: Request, res: Response): Promise<void> => {
  const found = await loadOwnListing(req, res);
  if (!found) return;
  if (await Booking.exists({ listing: found.listing._id, status: { $in: [...OPEN_BOOKING_STATUSES] } })) {
    res.status(409).json({ message: 'This service has open bookings. Pause it instead, or finish those bookings first.' });
    return;
  }
  for (const url of found.listing.images) await deleteImage(url).catch(() => undefined);
  await found.listing.deleteOne();
  res.json({ ok: true });
};

// POST /api/listings/:id/images  (multipart field "image")
export const addListingImage = async (req: Request, res: Response): Promise<void> => {
  const found = await loadOwnListing(req, res);
  if (!found) return;
  if (found.listing.images.length >= 5) {
    res.status(409).json({ message: 'A service can have at most 5 photos' });
    return;
  }
  const file = (req as any).file as Express.Multer.File | undefined;
  try {
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol).split(',')[0];
    const url = await uploadImage(file, `listings/${found.listing._id}`, `${proto}://${req.get('host')}`);
    found.listing.images.push(url);
    await found.listing.save();
    res.status(201).json(found.listing);
  } catch (err) {
    if (err instanceof ImageUploadError) {
      res.status(err.status).json({ code: err.code, message: err.message });
      return;
    }
    throw err;
  }
};

// DELETE /api/listings/:id/images  { url }
export const removeListingImage = async (req: Request, res: Response): Promise<void> => {
  const found = await loadOwnListing(req, res);
  if (!found) return;
  const url = String(req.body.url || '');
  if (!found.listing.images.includes(url)) {
    res.status(404).json({ message: 'Photo not found' });
    return;
  }
  found.listing.images = found.listing.images.filter((u) => u !== url);
  await found.listing.save();
  await deleteImage(url).catch(() => undefined);
  res.json(found.listing);
};

// ---------------- admin ----------------

// PATCH /api/listings/:id/moderation  { blocked: boolean }  (admin)
export const moderateListing = async (req: Request, res: Response): Promise<void> => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    res.status(400).json({ message: 'Invalid service id' });
    return;
  }
  const listing = await Listing.findById(req.params.id);
  if (!listing) {
    res.status(404).json({ message: 'Service not found' });
    return;
  }
  if (req.body.blocked) {
    listing.status = 'blocked';
    listing.pausedReason = 'admin';
  } else if (listing.status === 'blocked') {
    // Unblocked services come back paused; the provider re-activates within their plan.
    listing.status = 'paused';
    listing.pausedReason = 'provider';
  }
  await listing.save();
  await audit(req, listing.status === 'blocked' ? 'listing.block' : 'listing.unblock', { type: 'listing', id: listing._id }, `${listing.status === 'blocked' ? 'Blocked' : 'Unblocked'} "${listing.title}"`);
  res.json(listing);
};
