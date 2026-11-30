import express from 'express';
import { replyToReview, setReviewVisibility } from '../controllers/reviewController';
import { protect, requireRole } from '../middleware/authMiddleware';

// Mounted at /api/reviews. Creating and listing reviews live under
// /api/bookings/:id/review and /api/providers/:id/reviews.
const router = express.Router();

router.patch('/:id/reply', protect, requireRole('provider'), replyToReview);
router.patch('/:id/visibility', protect, requireRole('admin'), setReviewVisibility);

export default router;
