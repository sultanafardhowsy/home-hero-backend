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
import { protect, requireRole } from '../middleware/authMiddleware';

const router = express.Router();

router.post('/', protect, requireRole('customer'), createBooking);
router.get('/', protect, getMyBookings);
router.get('/policy', getBookingPolicy);
router.get('/:id', protect, getBookingById);
router.get('/:id/cancellation', protect, getCancellationQuote);
router.patch('/:id/status', protect, updateBookingStatus);
router.post('/:id/review', protect, requireRole('customer'), createReview);

export default router;
