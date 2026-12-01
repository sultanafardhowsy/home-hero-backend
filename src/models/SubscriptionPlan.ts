import mongoose from 'mongoose';

// Provider plans. The service limit lives only here: every limit check goes
// through services/entitlementService.ts, which reads this collection.
const subscriptionPlanSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true, trim: true }, // 'free' | 'pro' | 'business' | ...
    name: { type: String, required: true },
    nameBn: { type: String },
    priceMonthly: { type: Number, required: true, min: 0 }, // USD, display only; Stripe Price is authoritative
    // Maximum number of active listings. null = unlimited.
    serviceLimit: { type: Number, default: null, min: 0 },
    stripePriceId: { type: String },
    isActive: { type: Boolean, default: true },
    sortOrder: { type: Number, default: 0 },
  },
  { timestamps: true }
);

const SubscriptionPlan = mongoose.model('SubscriptionPlan', subscriptionPlanSchema);
export default SubscriptionPlan;
