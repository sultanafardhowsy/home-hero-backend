// Admin: categories, plans, platform settings and the audit log.
import { Request, Response } from 'express';
import Category from '../models/Category';
import SubscriptionPlan from '../models/SubscriptionPlan';
import Provider from '../models/Provider';
import AuditLog from '../models/AuditLog';
import { getUser } from '../middleware/authMiddleware';
import { audit } from '../services/auditService';
import { applyPlanLimits, FREE_PLAN_KEY } from '../services/entitlementService';
import { allSettings, SETTINGS, saveSettings } from '../services/settingsService';

// GET /api/admin/categories  (admin) — all categories, including hidden ones
export const listAllCategories = async (_req: Request, res: Response): Promise<void> => {
  res.json(await Category.find().sort({ sortOrder: 1, name: 1 }).lean());
};

// GET /api/admin/plans  (admin) — all plans with their Stripe price ids
export const listAllPlans = async (_req: Request, res: Response): Promise<void> => {
  res.json(await SubscriptionPlan.find().sort({ sortOrder: 1 }).lean());
};

// PATCH /api/admin/plans/:key  { name, nameBn, priceMonthly, serviceLimit, stripePriceId, isActive, sortOrder }
export const updatePlan = async (req: Request, res: Response): Promise<void> => {
  const plan = await SubscriptionPlan.findOne({ key: String(req.params.key) });
  if (!plan) {
    res.status(404).json({ message: 'Plan not found' });
    return;
  }
  const b = req.body;
  const before = { serviceLimit: plan.serviceLimit ?? null, priceMonthly: plan.priceMonthly, stripePriceId: plan.stripePriceId ?? null, isActive: plan.isActive };

  if (b.name !== undefined) {
    if (!String(b.name).trim()) return void res.status(400).json({ message: 'Plan name cannot be empty' });
    plan.name = String(b.name).trim().slice(0, 50);
  }
  if (b.nameBn !== undefined) plan.nameBn = String(b.nameBn).trim().slice(0, 50);
  if (b.priceMonthly !== undefined) {
    const n = Number(b.priceMonthly);
    if (!Number.isFinite(n) || n < 0 || n > 10000) return void res.status(400).json({ message: 'Price must be between 0 and 10000' });
    if (plan.key === FREE_PLAN_KEY && n !== 0) return void res.status(400).json({ message: 'The Free plan must stay free' });
    plan.priceMonthly = Math.round(n * 100) / 100;
  }
  if (b.serviceLimit !== undefined) {
    const unlimited = b.serviceLimit === null || b.serviceLimit === '';
    const n = Number(b.serviceLimit);
    if (!unlimited && (!Number.isInteger(n) || n < 1 || n > 1000)) {
      return void res.status(400).json({ message: 'Service limit must be a whole number from 1 to 1000, or unlimited' });
    }
    plan.serviceLimit = unlimited ? null : n;
  }
  if (b.stripePriceId !== undefined) {
    const id = String(b.stripePriceId || '').trim();
    if (id && !/^price_[A-Za-z0-9]+$/.test(id)) return void res.status(400).json({ message: 'Stripe price ids start with price_' });
    plan.stripePriceId = id || null;
  }
  if (b.isActive !== undefined) {
    if (plan.key === FREE_PLAN_KEY && !b.isActive) return void res.status(400).json({ message: 'The Free plan cannot be turned off' });
    plan.isActive = Boolean(b.isActive);
  }
  if (b.sortOrder !== undefined && Number.isFinite(Number(b.sortOrder))) plan.sortOrder = Number(b.sortOrder);
  await plan.save();

  // A new limit applies to everyone on the plan right away: extra services are
  // paused (never deleted) and come back if the limit is raised again.
  let adjusted = 0;
  if ((before.serviceLimit ?? null) !== (plan.serviceLimit ?? null)) {
    const providers = await Provider.find({ plan: plan.key }).select('_id').lean();
    for (const p of providers) {
      const { paused, restored } = await applyPlanLimits(p._id);
      if (paused || restored) adjusted++;
    }
  }
  await audit(req, 'plan.update', { type: 'plan', id: plan.key }, `Updated ${plan.name} plan`, {
    before,
    after: { serviceLimit: plan.serviceLimit ?? null, priceMonthly: plan.priceMonthly, stripePriceId: plan.stripePriceId ?? null, isActive: plan.isActive },
    providersAdjusted: adjusted,
  });
  res.json({ ...plan.toObject(), providersAdjusted: adjusted });
};

// GET /api/admin/settings  (admin)
export const getSettings = (_req: Request, res: Response) => {
  res.json({ values: allSettings(), limits: SETTINGS });
};

// PATCH /api/admin/settings  { commissionPercent, freeCancelHours, ... }  (admin)
export const updateSettings = async (req: Request, res: Response): Promise<void> => {
  const before = allSettings();
  const error = await saveSettings(req.body || {}, getUser(req)._id);
  if (error) {
    res.status(400).json({ message: error });
    return;
  }
  const after = allSettings();
  const changed = Object.keys(after).filter((k) => (before as any)[k] !== (after as any)[k]);
  if (changed.length) {
    await audit(req, 'settings.update', { type: 'settings', id: null }, `Changed ${changed.join(', ')}`, {
      before: Object.fromEntries(changed.map((k) => [k, (before as any)[k]])),
      after: Object.fromEntries(changed.map((k) => [k, (after as any)[k]])),
    });
  }
  res.json({ values: after, limits: SETTINGS });
};

// GET /api/admin/audit?action=&page=  (admin) — newest first
export const getAuditLog = async (req: Request, res: Response): Promise<void> => {
  const page = Math.max(1, Math.floor(Number(req.query.page)) || 1);
  const limit = 50;
  const filter: Record<string, unknown> = {};
  if (req.query.action) filter.action = new RegExp(`^${String(req.query.action).replace(/[^a-z._]/gi, '')}`);
  const [total, entries] = await Promise.all([
    AuditLog.countDocuments(filter),
    AuditLog.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
  ]);
  res.json({ entries, page, totalPages: Math.ceil(total / limit), total });
};
