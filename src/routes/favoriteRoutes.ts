import express from 'express';
import { getFavorites, getFavoriteIds, addFavorite, removeFavorite } from '../controllers/extrasController';
import { protect, requireRole } from '../middleware/authMiddleware';
import { rateLimit } from '../services/rateLimitService';

// Mounted at /api/favorites — a customer's saved services.
const router = express.Router();
router.use(protect, requireRole('customer'));
router.get('/', getFavorites);
router.get('/ids', getFavoriteIds);
router.post('/:listingId', rateLimit('favorite', { max: 120, windowMs: 60 * 60_000, by: 'user' }), addFavorite);
router.delete('/:listingId', removeFavorite);

export default router;
