import mongoose from 'mongoose';

export const LISTING_STATUSES = ['active', 'paused', 'draft', 'blocked'] as const;
export type ListingStatus = (typeof LISTING_STATUSES)[number];

// A service published by one provider: their own title, price, photos and area.
// Only 'active' listings are visible to customers and count toward the plan limit.
const listingSchema = new mongoose.Schema(
  {
    provider: { type: mongoose.Schema.Types.ObjectId, ref: 'Provider', required: true },
    category: { type: mongoose.Schema.Types.ObjectId, ref: 'Category', required: true },
    title: { type: String, required: true, trim: true, maxlength: 100 },
    description: { type: String, trim: true, maxlength: 2000 },
    // USD. Bookings copy this into their snapshot, so later edits don't change old bookings.
    price: { type: Number, required: true, min: 0 },
    priceUnit: { type: String, enum: ['hour', 'job'], default: 'hour' },
    images: {
      type: [String],
      default: [],
      validate: [(v: string[]) => v.length <= 5, 'A service can have at most 5 photos'],
    },
    serviceArea: { type: String, trim: true, maxlength: 120 },
    status: { type: String, enum: LISTING_STATUSES, default: 'active' },
    // Why a listing is paused: the provider chose to, the plan limit was exceeded
    // (restored automatically on upgrade), or an admin blocked it.
    pausedReason: { type: String, enum: ['provider', 'plan_limit', 'admin'] },
    // When it last became active; used to decide which listings stay active on downgrade.
    activatedAt: { type: Date },
  },
  { timestamps: true }
);

listingSchema.index({ provider: 1, status: 1 });
listingSchema.index({ category: 1, status: 1, price: 1 });
listingSchema.index({ title: 'text', description: 'text' });

const Listing = mongoose.model('Listing', listingSchema);
export default Listing;
