import mongoose from 'mongoose';

export const BOOKING_STATUSES = [
  'Pending', // customer sent a request
  'Accepted', // provider accepted, waiting for customer payment
  'Paid', // Stripe payment confirmed (set by the payment webhook only)
  'On the Way',
  'In Progress',
  'Awaiting Confirmation', // provider marked the job done; the customer confirms it
  'Disputed', // the customer reported a problem; an admin decides (see Dispute)
  'Completed', // confirmed by the customer (or automatically after a few days)
  'Cancelled', // cancelled by customer, or declined/cancelled by provider
] as const;

export type BookingStatus = (typeof BOOKING_STATUSES)[number];

// Money, tracked apart from the job status.
export const PAYMENT_STATUSES = ['unpaid', 'paid', 'partially_refunded', 'refunded'] as const;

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
    time: { type: String, required: true }, // slot start, "HH:MM" local time
    // When the booked slot starts (UTC). Older bookings only have date + time.
    startsAt: { type: Date },
    // "<providerId>|<date>|<time>" while the booking holds the slot; removed on
    // cancellation. Unique, so two active bookings can never take the same slot.
    slotKey: { type: String },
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
    paymentStatus: { type: String, enum: PAYMENT_STATUSES, default: 'unpaid' },
    refundAmount: { type: Number, default: 0 },
    // Set when the customer pays. platformFee + providerEarnings = price.
    platformFee: { type: Number },
    providerEarnings: { type: Number },
    stripeSessionId: { type: String },
    refundedAt: { type: Date },
    reviewed: { type: Boolean, default: false },
    workDoneAt: { type: Date }, // provider marked the job done
    completedAt: { type: Date },
    autoConfirmed: { type: Boolean },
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
bookingSchema.index({ slotKey: 1 }, { unique: true, sparse: true });
bookingSchema.index({ status: 1, workDoneAt: 1 });

const Booking = mongoose.model('Booking', bookingSchema);
export default Booking;
