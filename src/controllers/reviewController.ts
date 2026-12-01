import { Request, Response } from 'express';
import mongoose from 'mongoose';
import Review from '../models/Review';
import Booking from '../models/Booking';
import Provider from '../models/Provider';
import { getUser } from '../middleware/authMiddleware';
import { notifyProvider } from '../services/notificationService';
import { audit } from '../services/auditService';

// Recalculates a provider's average rating from their visible reviews.
export const refreshProviderRating = async (providerId: any) => {
  const [stats] = await Review.aggregate([
    { $match: { provider: new mongoose.Types.ObjectId(String(providerId)), hidden: { $ne: true } } },
    { $group: { _id: null, avg: { $avg: '$rating' }, count: { $sum: 1 } } },
  ]);
  await Provider.updateOne(
    { _id: providerId },
    { rating: stats ? Math.round(stats.avg * 10) / 10 : 0, reviewCount: stats?.count || 0 }
  );
};

// POST /api/bookings/:id/review  { rating, comment }  (customer, completed bookings only)
export const createReview = async (req: Request, res: Response): Promise<void> => {
  const user = getUser(req);
  if (!mongoose.isValidObjectId(req.params.id)) {
    res.status(400).json({ message: 'Invalid booking id' });
    return;
  }
  const rating = Number(req.body.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    res.status(400).json({ message: 'Rating must be a whole number from 1 to 5' });
    return;
  }

  const booking = await Booking.findById(req.params.id);
  if (!booking || String(booking.customer) !== String(user._id)) {
    res.status(404).json({ message: 'Booking not found' });
    return;
  }
  if (booking.status !== 'Completed') {
    res.status(409).json({ message: 'You can review a job once it is completed' });
    return;
  }

  try {
    const review = await Review.create({
      booking: booking._id,
      customer: user._id,
      provider: booking.provider,
      service: booking.service ?? null,
      listing: booking.listing ?? null,
      serviceTitle: booking.snapshot?.title ?? null,
      rating,
      comment: req.body.comment ? String(req.body.comment).slice(0, 1000) : null,
    });
    await Booking.updateOne({ _id: booking._id }, { $set: { reviewed: true } });
    await refreshProviderRating(booking.provider);
    await notifyProvider(booking.provider, {
      type: 'review',
      title: `New ${rating}★ review`,
      body: review.comment || `${user.name} rated your work ${rating} out of 5.`,
      link: '/dashboard/provider',
    });
    res.status(201).json(review);
  } catch (error: any) {
    if (error?.code === 11000) {
      res.status(409).json({ message: 'You already reviewed this booking' });
      return;
    }
    throw error;
  }
};

// GET /api/providers/:id/reviews  (public)
/** "Karim Customer" -> "Karim C." so public reviews don't show full names. */
export const shortName = (name?: string | null) => {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'Customer';
  return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1]![0]!.toUpperCase()}.` : parts[0]!;
};

/** A review as shown on public pages: no customer id or email, short name only. */
export const publicReview = (r: any) => ({
  _id: r._id,
  rating: r.rating,
  comment: r.comment,
  reply: r.reply,
  serviceTitle: r.serviceTitle || r.service?.name || null,
  listing: r.listing ?? null,
  customerName: shortName(r.customer?.name),
  createdAt: r.createdAt,
});

export const getProviderReviews = async (req: Request, res: Response): Promise<void> => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    res.status(400).json({ message: 'Invalid provider id' });
    return;
  }
  const reviews = await Review.find({ provider: String(req.params.id), hidden: { $ne: true } })
    .sort({ createdAt: -1 })
    .limit(50)
    .populate('customer', 'name')
    .populate('service', 'name')
    .lean();
  res.json(reviews.map(publicReview));
};

// PATCH /api/reviews/:id/reply  { reply }  (the reviewed provider)
export const replyToReview = async (req: Request, res: Response): Promise<void> => {
  const user = getUser(req);
  if (!mongoose.isValidObjectId(req.params.id)) {
    res.status(400).json({ message: 'Invalid review id' });
    return;
  }
  const [review, provider] = await Promise.all([
    Review.findById(req.params.id),
    Provider.findOne({ user: user._id }),
  ]);
  if (!review || !provider || String(review.provider) !== String(provider._id)) {
    res.status(404).json({ message: 'Review not found' });
    return;
  }
  review.reply = String(req.body.reply || '').slice(0, 1000);
  await review.save();
  res.json(review);
};

// PATCH /api/reviews/:id/visibility  { hidden }  (admin)
export const setReviewVisibility = async (req: Request, res: Response): Promise<void> => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    res.status(400).json({ message: 'Invalid review id' });
    return;
  }
  const review = await Review.findByIdAndUpdate(
    req.params.id,
    { hidden: Boolean(req.body.hidden) },
    { returnDocument: 'after' }
  );
  if (!review) {
    res.status(404).json({ message: 'Review not found' });
    return;
  }
  await refreshProviderRating(review.provider);
  await audit(req, review.hidden ? 'review.hide' : 'review.show', { type: 'review', id: review._id }, `${review.hidden ? 'Hid' : 'Showed'} a ${review.rating}★ review`);
  res.json(review);
};
