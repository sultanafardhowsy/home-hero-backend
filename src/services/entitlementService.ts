// The one place that decides how many services a provider may have active.
// Limits come from the SubscriptionPlan collection; nothing else hard-codes them.
import SubscriptionPlan from '../models/SubscriptionPlan';
import Listing from '../models/Listing';
import Provider from '../models/Provider';

export const FREE_PLAN_KEY = 'free';

export class EntitlementError extends Error {
  code = 'UPGRADE_REQUIRED';
  limit: number | null;
  constructor(limit: number | null) {
    super(
      `Your plan allows ${limit} active service${limit === 1 ? '' : 's'}. Upgrade your plan or pause another service first.`
    );
    this.limit = limit;
  }
}

/** The provider's plan document; falls back to the free plan if the key is unknown or inactive. */
export const getPlan = async (planKey?: string | null) => {
  const plan =
    (planKey && (await SubscriptionPlan.findOne({ key: planKey, isActive: true }).lean())) ||
    (await SubscriptionPlan.findOne({ key: FREE_PLAN_KEY }).lean());
  // A missing free plan would be a setup error; behave as 1 service rather than unlimited.
  return plan || { key: FREE_PLAN_KEY, name: 'Free', serviceLimit: 1, priceMonthly: 0 };
};

export const countActiveListings = (providerId: any) =>
  Listing.countDocuments({ provider: providerId, status: 'active' });

export interface Entitlement {
  plan: string;
  planName: string;
  limit: number | null; // null = unlimited
  activeCount: number;
  canActivateMore: boolean;
}

export const getEntitlement = async (provider: { _id: any; plan?: string | null }): Promise<Entitlement> => {
  const [plan, activeCount] = await Promise.all([getPlan(provider.plan), countActiveListings(provider._id)]);
  const limit = plan.serviceLimit ?? null;
  return {
    plan: plan.key,
    planName: plan.name,
    limit,
    activeCount,
    canActivateMore: limit === null || activeCount < limit,
  };
};

/**
 * Makes a listing active if the plan allows it. Re-checks after writing so two
 * activations racing each other can't push the provider over the limit.
 */
export const activateListing = async (listingId: any, provider: { _id: any; plan?: string | null }) => {
  const ent = await getEntitlement(provider);
  if (!ent.canActivateMore) throw new EntitlementError(ent.limit);

  const listing = await Listing.findOneAndUpdate(
    { _id: listingId, provider: provider._id, status: { $in: ['paused', 'draft'] } },
    { $set: { status: 'active', activatedAt: new Date() }, $unset: { pausedReason: 1 } },
    { returnDocument: 'after' }
  );
  if (!listing) return null;

  if (ent.limit !== null && (await countActiveListings(provider._id)) > ent.limit) {
    await Listing.updateOne({ _id: listing._id }, { $set: { status: 'paused', pausedReason: 'plan_limit' } });
    throw new EntitlementError(ent.limit);
  }
  return listing;
};

/**
 * Applies a plan change. Downgrade: keeps the most recently activated listings up to
 * the new limit and pauses the rest (never deletes them). Upgrade: re-activates
 * listings that were paused only because of the plan limit, oldest first.
 * The provider can later swap which ones are active.
 */
export const applyPlanLimits = async (providerId: any) => {
  const provider = await Provider.findById(providerId);
  if (!provider) return { paused: 0, restored: 0 };
  const plan = await getPlan(provider.plan);
  const limit = plan.serviceLimit ?? null;

  const active = await Listing.find({ provider: provider._id, status: 'active' }).sort({ activatedAt: -1, createdAt: -1 });
  let paused = 0;
  let restored = 0;

  if (limit !== null && active.length > limit) {
    const extra = active.slice(limit).map((l) => l._id);
    const r = await Listing.updateMany({ _id: { $in: extra } }, { $set: { status: 'paused', pausedReason: 'plan_limit' } });
    paused = r.modifiedCount;
  } else {
    const room = limit === null ? Infinity : limit - active.length;
    if (room > 0) {
      const waiting = await Listing.find({ provider: provider._id, status: 'paused', pausedReason: 'plan_limit' })
        .sort({ activatedAt: 1, createdAt: 1 })
        .limit(Number.isFinite(room) ? room : 0);
      if (waiting.length) {
        const r = await Listing.updateMany(
          { _id: { $in: waiting.map((l) => l._id) } },
          { $set: { status: 'active', activatedAt: new Date() }, $unset: { pausedReason: 1 } }
        );
        restored = r.modifiedCount;
      }
    }
  }
  return { paused, restored };
};
