import express from 'express';
import { getAdminStats, getUsers } from '../controllers/adminController';
import { protect, requireRole } from '../middleware/authMiddleware';

const router = express.Router();

router.use(protect, requireRole('admin'));
router.get('/stats', getAdminStats);
router.get('/users', getUsers);

export default router;
