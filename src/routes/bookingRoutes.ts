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
import { protect, requireRole } from '../middleware/authMiddleware';

const router = express.Router();

router.post('/', protect, requireRole('customer'), createBooking);
router.get('/', protect, getMyBookings);
router.get('/policy', getBookingPolicy);
router.get('/:id', protect, getBookingById);
router.get('/:id/cancellation', protect, getCancellationQuote);
router.patch('/:id/status', protect, updateBookingStatus);
router.post('/:id/review', protect, requireRole('customer'), createReview);
router.post('/:id/dispute', protect, requireRole('customer'), openDispute);
router.get('/:id/dispute', protect, getDispute);
router.patch('/:id/dispute/response', protect, requireRole('provider'), respondToDispute);

export default router;
