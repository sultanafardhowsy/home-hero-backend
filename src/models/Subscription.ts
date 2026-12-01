import mongoose from 'mongoose';

// Mirror of a provider's Stripe subscription to the Pro plan.
// Stripe is the source of truth; this is kept in sync by the webhook.
const subscriptionSchema = new mongoose.Schema(
  {
    provider: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Provider',
      required: true,
    },
    stripeCustomerId: { type: String, required: true },
    stripeSubscriptionId: { type: String, required: true, unique: true },
    // Key of the SubscriptionPlan this subscription is for ('pro', 'business', ...).
    planTier: { type: String, default: 'pro' },
    // Raw Stripe status: active, trialing, past_due, canceled, unpaid, incomplete, ...
    status: { type: String, required: true },
    currentPeriodEnd: { type: Date },
    cancelAtPeriodEnd: { type: Boolean, default: false },
  },
  {
    timestamps: true,
  }
);

const Subscription = mongoose.model('Subscription', subscriptionSchema);
export default Subscription;
