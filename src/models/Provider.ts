import mongoose from 'mongoose';

const providerSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
    },
    businessName: {
      type: String,
      required: true,
      trim: true,
    },
    // The service categories this provider offers (e.g. "Plumbing").
    // Free plan: up to FREE_PLAN_SERVICE_LIMIT. Pro plan: unlimited.
    skills: {
      type: [String],
      default: [],
    },
    bio: { type: String, maxlength: 1000 },
    experience: { type: String },
    certifications: { type: [String] },
    serviceArea: { type: String, trim: true },
    // Hourly / call-out rate in USD. Booking prices are taken from here, never from the client.
    pricing: { type: Number, min: 0, default: 50 },
    availability: { type: Boolean, default: true },
    rating: { type: Number, default: 0 },
    reviewCount: { type: Number, default: 0 },
    // Platform plan. Set to 'pro' by the Stripe subscription webhook (phase 2).
    plan: {
      type: String,
      enum: ['free', 'pro'],
      default: 'free',
    },
    planExpiresAt: { type: Date },
    // Services hidden when a Pro plan ends; restored if the provider upgrades again.
    inactiveSkills: { type: [String], default: [] },
    stripeCustomerId: { type: String },
    // Stripe Connect Express account used to pay this provider automatically.
    stripeAccountId: { type: String },
    payoutsEnabled: { type: Boolean, default: false },
    // Set by admins.
    verified: { type: Boolean, default: false },
    suspended: { type: Boolean, default: false },
  },
  {
    timestamps: true,
  }
);

providerSchema.index({ skills: 1, availability: 1 });

const Provider = mongoose.model('Provider', providerSchema);
export default Provider;
