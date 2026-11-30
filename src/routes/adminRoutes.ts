import express from 'express';
import {
  getAdminStats,
  getUsers,
  updateUser,
  updateProvider,
  getBookings,
  getPendingPayouts,
  markPaidOut,
} from '../controllers/adminController';
import { protect, requireRole } from '../middleware/authMiddleware';

const router = express.Router();

router.use(protect, requireRole('admin'));
router.get('/stats', getAdminStats);
router.get('/users', getUsers);
router.patch('/users/:id', updateUser);
router.patch('/providers/:id', updateProvider);
router.get('/bookings', getBookings);
router.get('/payouts', getPendingPayouts);
router.patch('/payments/:id/payout', markPaidOut);

export default router;
