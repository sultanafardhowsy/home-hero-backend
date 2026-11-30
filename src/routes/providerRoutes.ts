import express from 'express';
import {
  getProviders,
  getProviderById,
  getMyProfile,
  updateMyProfile,
} from '../controllers/providerController';
import { getProviderReviews } from '../controllers/reviewController';
import { protect, requireRole } from '../middleware/authMiddleware';

const router = express.Router();

// /me must stay before /:id
router.get('/me', protect, requireRole('provider'), getMyProfile);
router.patch('/me', protect, requireRole('provider'), updateMyProfile);
router.put('/me', protect, requireRole('provider'), updateMyProfile);

router.get('/', getProviders);
router.get('/:id', getProviderById);
router.get('/:id/reviews', getProviderReviews);

export default router;
