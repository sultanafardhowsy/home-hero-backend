import mongoose from 'mongoose';
import { DEFAULT_WORKING_HOURS } from '../services/scheduleService';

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
    // DEPRECATED (before Phase A): category names the provider offered. Providers now
    // publish Listings; this is only read once by the data migration.
    skills: {
      type: [String],
      default: [],
    },
    bio: { type: String, maxlength: 1000 },
    experience: { type: String },
    certifications: { type: [String] },
    serviceArea: { type: String, trim: true },
    // DEPRECATED: each Listing has its own price now. Used as the default for migrated listings.
    pricing: { type: Number, min: 0, default: 50 },
    availability: { type: Boolean, default: true },
    // Weekly hours customers can book (local time). Days not listed are days off.
    workingHours: {
      type: [{ _id: false, day: { type: Number, min: 0, max: 6 }, start: String, end: String }],
      default: () => DEFAULT_WORKING_HOURS.map((h) => ({ ...h })),
    },
    rating: { type: Number, default: 0 },
    reviewCount: { type: Number, default: 0 },
    // Key of the SubscriptionPlan the provider is on ('free', 'pro', 'business').
    // Set by the Stripe subscription webhook; limits come from the plan document.
    plan: { type: String, default: 'free', trim: true },
    planExpiresAt: { type: Date },
    // DEPRECATED: replaced by Listing.status = 'paused' with pausedReason 'plan_limit'.
    inactiveSkills: { type: [String], default: [] },
    stripeCustomerId: { type: String },
    // Stripe Connect Express account used to pay this provider automatically.
    stripeAccountId: { type: String },
    payoutsEnabled: { type: Boolean, default: false },
    // Approved once by an admin before customers can see or book the provider.
    // draft: documents not sent yet; pending: waiting for an admin; rejected: the
    // provider can fix and resend. Providers who joined before approvals existed
    // were approved by a migration.
    approvalStatus: { type: String, enum: ['draft', 'pending', 'approved', 'rejected'], default: 'draft' },
    approvalNote: { type: String, maxlength: 1000 }, // admin's reason when rejecting
    submittedAt: { type: Date },
    reviewedAt: { type: Date },
    // Private identity/business documents (stored privately; see imageService).
    documents: {
      type: [
        {
          kind: { type: String, enum: ['national_id', 'trade_license', 'certificate', 'other'], required: true },
          path: { type: String, required: true },
          contentType: String,
          size: Number,
          uploadedAt: { type: Date, default: Date.now },
        },
      ],
      default: [],
    },
    // Set by admins.
    verified: { type: Boolean, default: false },
    suspended: { type: Boolean, default: false },
  },
  {
    timestamps: true,
  }
);

providerSchema.index({ suspended: 1, availability: 1 });
providerSchema.index({ approvalStatus: 1, submittedAt: 1 });

const Provider = mongoose.model('Provider', providerSchema);
export default Provider;
