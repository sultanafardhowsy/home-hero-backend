import { Request, Response } from 'express';
import mongoose from 'mongoose';
import Category from '../models/Category';
import Listing from '../models/Listing';
import SubscriptionPlan from '../models/SubscriptionPlan';
import { VISIBLE_PROVIDER } from '../services/visibility';
import { audit } from '../services/auditService';

// GET /api/categories  (public) — active categories with how many active listings each has
export const getCategories = async (_req: Request, res: Response): Promise<void> => {
  const [categories, counts] = await Promise.all([
    Category.find({ isActive: true }).sort({ sortOrder: 1, name: 1 }).lean(),
    Listing.aggregate([{ $match: { status: 'active' } }, { $group: { _id: '$category', n: { $sum: 1 } } }]),
  ]);
  const countBy = new Map(counts.map((c) => [String(c._id), c.n as number]));
  res.json(categories.map((c) => ({ ...c, listingCount: countBy.get(String(c._id)) || 0 })));
};

// POST /api/categories  (admin)
export const createCategory = async (req: Request, res: Response): Promise<void> => {
  const { key, name, nameBn, description, descriptionBn, icon, sortOrder } = req.body;
  if (!name || !String(name).trim()) {
    res.status(400).json({ message: 'Name is required' });
    return;
  }
  const finalKey = String(key || name).trim();
  if (await Category.exists({ key: finalKey })) {
    res.status(409).json({ message: 'A category with this key already exists' });
    return;
  }
  const category = await Category.create({ key: finalKey, name, nameBn, description, descriptionBn, icon, sortOrder });
  await audit(req, 'category.create', { type: 'category', id: category._id }, `Created category ${category.name}`);
  res.status(201).json(category);
};

// PATCH /api/categories/:id  (admin)
export const updateCategory = async (req: Request, res: Response): Promise<void> => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    res.status(400).json({ message: 'Invalid category id' });
    return;
  }
  const update: Record<string, unknown> = {};
  for (const k of ['name', 'nameBn', 'description', 'descriptionBn', 'icon', 'isActive', 'sortOrder']) {
    if (req.body[k] !== undefined) update[k] = req.body[k];
  }
  const category = await Category.findByIdAndUpdate(req.params.id, update, { returnDocument: 'after', runValidators: true });
  if (!category) {
    res.status(404).json({ message: 'Category not found' });
    return;
  }
  await audit(req, 'category.update', { type: 'category', id: category._id }, `Updated category ${category.name}`, update);
  res.json(category);
};

// GET /api/plans  (public) — subscription plans for the pricing page
export const getPlans = async (_req: Request, res: Response): Promise<void> => {
  const plans = await SubscriptionPlan.find({ isActive: true })
    .select('key name nameBn priceMonthly serviceLimit sortOrder')
    .sort({ sortOrder: 1 })
    .lean();
  res.json(plans);
};

// ---- Compatibility for the pre-Phase-A frontend (/api/services) ----

// GET /api/services — categories in the old "service" shape
export const legacyGetServices = async (_req: Request, res: Response): Promise<void> => {
  const categories = await Category.find({ isActive: true }).sort({ sortOrder: 1 }).lean();
  res.json(categories.map((c) => ({ _id: c._id, name: c.name, category: c.key, description: c.description, image: c.icon, isActive: true })));
};

// GET /api/services/:id/providers — providers with an active listing in the category,
// with the listing's price exposed as `pricing` (old booking modal).
export const legacyGetServiceProviders = async (req: Request, res: Response): Promise<void> => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    res.status(400).json({ message: 'Invalid service id' });
    return;
  }
  const listings = await Listing.find({ category: String(req.params.id), status: 'active' })
    .populate({ path: 'provider', match: { ...VISIBLE_PROVIDER, availability: true }, select: 'businessName rating reviewCount serviceArea plan verified user', populate: { path: 'user', select: 'name' } })
    .lean();
  res.json(
    listings
      .filter((l) => l.provider)
      .map((l) => ({ ...(l.provider as object), pricing: l.price }))
  );
};
