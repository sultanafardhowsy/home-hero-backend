import mongoose from 'mongoose';

// One record per successful Stripe charge: a booking payment or a Pro plan invoice.
// Amounts are in major units (e.g. dollars).
const paymentSchema = new mongoose.Schema(
  {
    type: { type: String, enum: ['booking', 'subscription'], required: true },
    booking: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking' },
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    provider: { type: mongoose.Schema.Types.ObjectId, ref: 'Provider' },
    amount: { type: Number, required: true },
    // Booking payments: what the platform keeps and what the provider earns.
    platformFee: { type: Number, default: 0 },
    providerAmount: { type: Number, default: 0 },
    currency: { type: String, default: 'usd' },
    status: { type: String, enum: ['succeeded', 'partially_refunded', 'refunded'], default: 'succeeded' },
    refundedAmount: { type: Number, default: 0 },
    // Stripe ids. `stripeRef` is the Checkout Session id (bookings) or Invoice id
    // (subscriptions) and is unique, which makes webhook handling idempotent.
    stripeRef: { type: String, required: true, unique: true },
    paymentIntentId: { type: String },
    refundId: { type: String },
    // How the provider gets their share: 'connect' = Stripe transfers it automatically,
    // 'manual' = the admin pays it out and marks it paid here.
    payoutMethod: { type: String, enum: ['connect', 'manual'] },
    payoutStatus: { type: String, enum: ['pending', 'transferred', 'paid_out', 'not_due'] },
    paidOutAt: { type: Date },
    payoutReference: { type: String, maxlength: 200 },
  },
  { timestamps: true }
);

paymentSchema.index({ provider: 1, createdAt: -1 });
paymentSchema.index({ customer: 1, createdAt: -1 });

const Payment = mongoose.model('Payment', paymentSchema);
export default Payment;
