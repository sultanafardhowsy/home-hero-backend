import { Request, Response } from 'express';
import mongoose from 'mongoose';
import Provider from '../models/Provider';
import { parseWorkingHours } from '../services/scheduleService';
import Listing from '../models/Listing';
import Booking from '../models/Booking';
import { VISIBLE_PROVIDER } from '../services/visibility';
import { approvalView } from './approvalController';
import Category from '../models/Category';
import { getUser } from '../middleware/authMiddleware';
import { getEntitlement } from '../services/entitlementService';

// Never expose password hashes or other private user fields.
// Public pages show the name only; customers contact providers through bookings.
export const PUBLIC_PROVIDER_USER_FIELDS = 'name';
// Billing, moderation and deprecated fields that only the provider and admins should see.
export const PRIVATE_PROVIDER_FIELDS =
  '-stripeCustomerId -stripeAccountId -inactiveSkills -skills -pricing -suspended -planExpiresAt -documents -approvalNote -approvalStatus -submittedAt -reviewedAt';

export const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// GET /api/providers  (public) — providers with at least one active listing.
// ?category=<key or id>&area=&q=  (listing-level search lives at /api/listings)
export const getProviders = async (req: Request, res: Response): Promise<void> => {
  const { category, area, q } = req.query;
  const listingFilter: Record<string, unknown> = { status: 'active' };
  if (category) {
    const cat = mongoose.isValidObjectId(category)
      ? await Category.findById(category)
      : await Category.findOne({ key: new RegExp(`^${escapeRegex(String(category))}$`, 'i') });
    if (!cat) {
      res.json([]);
      return;
    }
    listingFilter.category = cat._id;
  }
  const providerIds = await Listing.distinct('provider', listingFilter);

  const filter: Record<string, unknown> = { _id: { $in: providerIds }, availability: true, ...VISIBLE_PROVIDER };
  if (area) filter.serviceArea = new RegExp(escapeRegex(String(area)), 'i');
  if (q) filter.businessName = new RegExp(escapeRegex(String(q)), 'i');

  const providers = await Provider.find(filter)
    .select(PRIVATE_PROVIDER_FIELDS)
    .populate('user', PUBLIC_PROVIDER_USER_FIELDS)
    .sort({ rating: -1 })
    .limit(50);
  res.json(providers);
};

// GET /api/providers/:id  (public) — profile plus their active listings
export const getProviderById = async (req: Request, res: Response): Promise<void> => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    res.status(400).json({ message: 'Invalid provider id' });
    return;
  }
  const provider = await Provider.findOne({ _id: req.params.id, ...VISIBLE_PROVIDER })
    .select(PRIVATE_PROVIDER_FIELDS)
    .populate('user', PUBLIC_PROVIDER_USER_FIELDS)
    .lean();
  if (!provider) {
    res.status(404).json({ message: 'Provider not found' });
    return;
  }
  const [listings, completedJobs] = await Promise.all([
    Listing.find({ provider: provider._id, status: 'active' })
      .populate('category', 'key name nameBn icon')
      .sort({ activatedAt: -1 })
      .lean(),
    Booking.countDocuments({ provider: provider._id, status: 'Completed' }),
  ]);
  res.json({ ...provider, listings, completedJobs });
};

const withEntitlement = async (provider: any) => {
  const { documents: _docs, ...rest } = provider.toObject();
  return { ...rest, ...approvalView(provider), entitlement: await getEntitlement(provider) };
};

// GET /api/providers/me  (provider)
export const getMyProfile = async (req: Request, res: Response): Promise<void> => {
  const user = getUser(req);
  let provider = await Provider.findOne({ user: user._id });
  // Self-heal accounts created before the profile was auto-created.
  if (!provider) {
    provider = await Provider.create({ user: user._id, businessName: `${user.name}'s Services` });
  }
  res.json(await withEntitlement(provider));
};

// PATCH /api/providers/me  (provider) — business details. Services are managed at /api/listings.
export const updateMyProfile = async (req: Request, res: Response): Promise<void> => {
  const user = getUser(req);
  const provider = await Provider.findOne({ user: user._id });
  if (!provider) {
    res.status(404).json({ message: 'Provider profile not found' });
    return;
  }

  const { businessName, experience, bio, serviceArea, availability, certifications, workingHours } = req.body;

  if (workingHours !== undefined) {
    const hours = parseWorkingHours(workingHours);
    if (!hours) {
      res.status(400).json({ message: 'Working hours are not valid' });
      return;
    }
    provider.set('workingHours', hours);
  }

  if (businessName !== undefined) {
    if (!String(businessName).trim()) {
      res.status(400).json({ message: 'Business name cannot be empty' });
      return;
    }
    provider.businessName = String(businessName).trim().slice(0, 100);
  }
  if (experience !== undefined) provider.experience = String(experience).slice(0, 100);
  if (bio !== undefined) provider.bio = String(bio).slice(0, 1000);
  if (serviceArea !== undefined) provider.serviceArea = String(serviceArea).slice(0, 120);
  if (availability !== undefined) provider.availability = Boolean(availability);
  if (certifications !== undefined && Array.isArray(certifications)) {
    provider.certifications = certifications.map((c: unknown) => String(c).slice(0, 100)).slice(0, 20);
  }

  await provider.save();
  res.json(await withEntitlement(provider));
};
