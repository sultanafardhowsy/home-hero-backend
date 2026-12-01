import express from 'express';
import { registerUser, loginUser, getMe, changePassword, logoutAll } from '../controllers/authController';
import { protect } from '../middleware/authMiddleware';
import { rateLimit } from '../services/rateLimitService';

const router = express.Router();

// Sign-ups per IP, and login attempts per IP (failed logins per email are limited
// separately in the controller).
router.post('/register', rateLimit('register', { max: 10, windowMs: 60 * 60_000 }), registerUser);
router.post('/login', rateLimit('login', { max: 30, windowMs: 15 * 60_000 }), loginUser);
router.get('/me', protect, getMe);
router.patch('/password', protect, rateLimit('password', { max: 5, windowMs: 60 * 60_000, by: 'user' }), changePassword);
router.post('/logout-all', protect, logoutAll);

export default router;
