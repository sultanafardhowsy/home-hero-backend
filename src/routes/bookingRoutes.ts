import express from 'express';
import {
  createBooking,
  getMyBookings,
  getBookingById,
  updateBookingStatus,
} from '../controllers/bookingController';
import { protect, requireRole } from '../middleware/authMiddleware';

const router = express.Router();

router.post('/', protect, requireRole('customer'), createBooking);
router.get('/', protect, getMyBookings);
router.get('/:id', protect, getBookingById);
router.patch('/:id/status', protect, updateBookingStatus);

export default router;
