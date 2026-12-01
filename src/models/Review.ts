import mongoose from 'mongoose';

// One review per completed booking, written by the customer.
const reviewSchema = new mongoose.Schema(
  {
    booking: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', required: true, unique: true },
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    provider: { type: mongoose.Schema.Types.ObjectId, ref: 'Provider', required: true },
    service: { type: mongoose.Schema.Types.ObjectId, ref: 'Service' }, // legacy
    // The provider's service that was reviewed (bookings made since Phase A).
    listing: { type: mongoose.Schema.Types.ObjectId, ref: 'Listing' },
    // Title of the booked service at the time (from the booking snapshot).
    serviceTitle: { type: String },
    rating: { type: Number, required: true, min: 1, max: 5 },
    comment: { type: String, trim: true, maxlength: 1000 },
    // Optional public reply from the provider.
    reply: { type: String, trim: true, maxlength: 1000 },
    // Admins can hide abusive reviews; hidden reviews don't count toward the rating.
    hidden: { type: Boolean, default: false },
  },
  { timestamps: true }
);

reviewSchema.index({ provider: 1, createdAt: -1 });
reviewSchema.index({ listing: 1, createdAt: -1 });

const Review = mongoose.model('Review', reviewSchema);
export default Review;
