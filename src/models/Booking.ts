import mongoose from 'mongoose';

export const BOOKING_STATUSES = [
  'Pending', // customer sent a request
  'Accepted', // provider accepted, waiting for customer payment
  'Paid', // Stripe payment confirmed (set by the payment webhook only)
  'On the Way',
  'In Progress',
  'Completed',
  'Cancelled', // cancelled by customer, or declined/cancelled by provider
] as const;

export type BookingStatus = (typeof BOOKING_STATUSES)[number];

const bookingSchema = new mongoose.Schema(
  {
    customer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    provider: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Provider',
      required: true,
    },
    // The provider's listing that was booked (bookings made before Phase A only have `service`).
    listing: { type: mongoose.Schema.Types.ObjectId, ref: 'Listing' },
    category: { type: mongoose.Schema.Types.ObjectId, ref: 'Category' },
    // LEGACY: catalog service for bookings made before Phase A.
    service: { type: mongoose.Schema.Types.ObjectId, ref: 'Service' },
    // Copy of what was booked, so history stays correct if the listing changes or is deleted.
    snapshot: {
      title: { type: String },
      categoryKey: { type: String },
      categoryName: { type: String },
      price: { type: Number },
      priceUnit: { type: String },
    },
    date: { type: Date, required: true },
    time: { type: String, required: true },
    address: { type: String, required: true, trim: true },
    notes: { type: String, maxlength: 1000 },
    status: {
      type: String,
      enum: BOOKING_STATUSES,
      default: 'Pending',
    },
    // Snapshot of the provider's rate when the booking was made (USD).
    price: { type: Number, required: true, min: 0 },
    cancelledBy: { type: String, enum: ['customer', 'provider', 'admin'] },
    cancelReason: { type: String, maxlength: 500 },
    paidAt: { type: Date },
    // Set when the customer pays. platformFee + providerEarnings = price.
    platformFee: { type: Number },
    providerEarnings: { type: Number },
    stripeSessionId: { type: String },
    refundedAt: { type: Date },
    reviewed: { type: Boolean, default: false },
    completedAt: { type: Date },
    statusHistory: [
      {
        _id: false,
        status: { type: String, enum: BOOKING_STATUSES },
        by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        at: { type: Date, default: Date.now },
      },
    ],
  },
  {
    timestamps: true,
  }
);

bookingSchema.index({ customer: 1, createdAt: -1 });
bookingSchema.index({ provider: 1, createdAt: -1 });

const Booking = mongoose.model('Booking', bookingSchema);
export default Booking;
