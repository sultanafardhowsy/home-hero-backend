import { Request, Response } from 'express';
import mongoose from 'mongoose';
import Provider from '../models/Provider';
import { getUser } from '../middleware/authMiddleware';
import { FREE_PLAN_SERVICE_LIMIT } from '../config/env';

// Never expose password hashes or other private user fields.
export const PUBLIC_PROVIDER_USER_FIELDS = 'name email';
// Billing and moderation fields that only the provider and admins should see.
export const PRIVATE_PROVIDER_FIELDS = '-stripeCustomerId -stripeAccountId -inactiveSkills -suspended -planExpiresAt';

export const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const serviceLimitFor = (plan?: string) =>
  plan === 'pro' ? Infinity : FREE_PLAN_SERVICE_LIMIT;

// GET /api/providers  (public) — ?skill=Plumbing&area=Dhaka&q=name&minPrice=&maxPrice=
export const getProviders = async (req: Request, res: Response): Promise<void> => {
  try {
    const { skill, area, q, minPrice, maxPrice } = req.query;
    const filter: Record<string, any> = { availability: true, suspended: { $ne: true } };

    if (skill) filter.skills = new RegExp(`^${escapeRegex(String(skill))}$`, 'i');
    if (area) filter.serviceArea = new RegExp(escapeRegex(String(area)), 'i');
    if (q) filter.businessName = new RegExp(escapeRegex(String(q)), 'i');
    if (minPrice || maxPrice) {
      filter.pricing = {};
      if (minPrice) filter.pricing.$gte = Number(minPrice);
      if (maxPrice) filter.pricing.$lte = Number(maxPrice);
    }

    // Hide providers that haven't picked any service yet.
    filter['skills.0'] = { $exists: true };

    const providers = await Provider.find(filter)
      .select(PRIVATE_PROVIDER_FIELDS)
      .populate('user', PUBLIC_PROVIDER_USER_FIELDS)
      .sort({ plan: -1, rating: -1 })
      .limit(50);

    res.json(providers);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
};

// GET /api/providers/:id  (public)
export const getProviderById = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      res.status(400).json({ message: 'Invalid provider id' });
      return;
    }
    const provider = await Provider.findOne({ _id: req.params.id, suspended: { $ne: true } })
      .select(PRIVATE_PROVIDER_FIELDS)
      .populate('user', PUBLIC_PROVIDER_USER_FIELDS);
    if (!provider) {
      res.status(404).json({ message: 'Provider not found' });
      return;
    }
    res.json(provider);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
};

const withPlanInfo = (provider: any) => {
  const obj = provider.toObject();
  const limit = serviceLimitFor(obj.plan);
  return {
    ...obj,
    serviceLimit: Number.isFinite(limit) ? limit : null, // null = unlimited
    canAddMoreServices: obj.skills.length < limit,
  };
};

// GET /api/providers/me  (provider)
export const getMyProfile = async (req: Request, res: Response): Promise<void> => {
  try {
    const user = getUser(req);
    let provider = await Provider.findOne({ user: user._id });
    // Self-heal accounts created before the profile was auto-created.
    if (!provider) {
      provider = await Provider.create({
        user: user._id,
        businessName: `${user.name}'s Services`,
        skills: [],
      });
    }
    res.json(withPlanInfo(provider));
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
};

// PATCH /api/providers/me  (provider) — also accepts PUT
export const updateMyProfile = async (req: Request, res: Response): Promise<void> => {
  try {
    const user = getUser(req);
    const provider = await Provider.findOne({ user: user._id });
    if (!provider) {
      res.status(404).json({ message: 'Provider profile not found' });
      return;
    }

    const { businessName, skills, pricing, experience, bio, serviceArea, availability, certifications } =
      req.body;

    if (skills !== undefined) {
      if (!Array.isArray(skills) || skills.some((s) => typeof s !== 'string' || !s.trim())) {
        res.status(400).json({ message: 'skills must be a list of service names' });
        return;
      }
      const unique = [...new Set(skills.map((s: string) => s.trim()))];
      const limit = serviceLimitFor(provider.plan);
      if (unique.length > limit) {
        res.status(403).json({
          code: 'UPGRADE_REQUIRED',
          message: `The free plan includes ${FREE_PLAN_SERVICE_LIMIT} service. Upgrade to Pro to offer more services.`,
          serviceLimit: limit,
        });
        return;
      }
      provider.skills = unique;
    }

    if (businessName !== undefined) {
      if (!String(businessName).trim()) {
        res.status(400).json({ message: 'Business name cannot be empty' });
        return;
      }
      provider.businessName = String(businessName).trim();
    }
    if (pricing !== undefined) {
      const n = Number(pricing);
      if (!Number.isFinite(n) || n < 0) {
        res.status(400).json({ message: 'pricing must be a positive number' });
        return;
      }
      provider.pricing = n;
    }
    if (experience !== undefined) provider.experience = experience;
    if (bio !== undefined) provider.bio = bio;
    if (serviceArea !== undefined) provider.serviceArea = serviceArea;
    if (availability !== undefined) provider.availability = Boolean(availability);
    if (certifications !== undefined) provider.certifications = certifications;

    await provider.save();
    res.json(withPlanInfo(provider));
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
};
