import mongoose from 'mongoose';

export const DISPUTE_REASONS = ['not_done', 'poor_quality', 'no_show', 'damage', 'overcharged', 'other'] as const;

// A customer's complaint about a job. While it is open the booking is "Disputed":
// it is not confirmed automatically and the provider is not paid out. An admin
// resolves it by releasing the payment to the provider or refunding the customer.
const disputeSchema = new mongoose.Schema(
  {
    booking: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', required: true, unique: true },
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    provider: { type: mongoose.Schema.Types.ObjectId, ref: 'Provider', required: true },
    reason: { type: String, enum: DISPUTE_REASONS, required: true },
    description: { type: String, required: true, trim: true, maxlength: 2000 },
    providerResponse: { type: String, trim: true, maxlength: 2000 },
    respondedAt: { type: Date },
    // Booking status when the dispute was opened.
    previousStatus: { type: String },
    status: { type: String, enum: ['open', 'resolved'], default: 'open' },
    outcome: { type: String, enum: ['release', 'refund'] },
    refundPercent: { type: Number, min: 0, max: 100 },
    adminNote: { type: String, trim: true, maxlength: 2000 },
    resolvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    resolvedAt: { type: Date },
  },
  { timestamps: true }
);

disputeSchema.index({ status: 1, createdAt: -1 });

const Dispute = mongoose.model('Dispute', disputeSchema);
export default Dispute;
