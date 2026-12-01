import { rateLimit } from '../services/rateLimitService';
import express from 'express';
import {
  createBooking,
  getMyBookings,
  getBookingById,
  updateBookingStatus,
  getCancellationQuote,
  getBookingPolicy,
} from '../controllers/bookingController';
import { createReview } from '../controllers/reviewController';
import { openDispute, getDispute, respondToDispute } from '../controllers/disputeController';
import { getReceipt } from '../controllers/extrasController';
import { protect, requireRole } from '../middleware/authMiddleware';

const router = express.Router();

router.post('/', protect, requireRole('customer'), rateLimit('booking', { max: 20, windowMs: 60 * 60_000, by: 'user' }), createBooking);
router.get('/', protect, getMyBookings);
router.get('/policy', getBookingPolicy);
router.get('/:id', protect, getBookingById);
router.get('/:id/cancellation', protect, getCancellationQuote);
router.get('/:id/receipt', protect, getReceipt);
router.patch('/:id/status', protect, updateBookingStatus);
router.post('/:id/review', protect, requireRole('customer'), rateLimit('review', { max: 20, windowMs: 60 * 60_000, by: 'user' }), createReview);
router.post('/:id/dispute', protect, requireRole('customer'), rateLimit('dispute', { max: 10, windowMs: 24 * 60 * 60_000, by: 'user' }), openDispute);
router.get('/:id/dispute', protect, getDispute);
router.patch('/:id/dispute/response', protect, requireRole('provider'), respondToDispute);

export default router;
