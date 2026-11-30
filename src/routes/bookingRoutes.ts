import express from 'express';
import {
  createBooking,
  getMyBookings,
  getBookingById,
  updateBookingStatus,
} from '../controllers/bookingController';
import { createReview } from '../controllers/reviewController';
import { protect, requireRole } from '../middleware/authMiddleware';

const router = express.Router();

router.post('/', protect, requireRole('customer'), createBooking);
router.get('/', protect, getMyBookings);
router.get('/:id', protect, getBookingById);
router.patch('/:id/status', protect, updateBookingStatus);
router.post('/:id/review', protect, requireRole('customer'), createReview);

export default router;
