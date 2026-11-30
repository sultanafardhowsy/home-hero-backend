import express from 'express';
import {
  checkoutBooking,
  createSubscriptionCheckout,
  createBillingPortal,
  verifyCheckoutSession,
  getMyPayments,
} from '../controllers/paymentController';
import { protect, requireRole } from '../middleware/authMiddleware';

// The Stripe webhook is mounted separately in index.ts because it needs the raw body.
const router = express.Router();

router.post('/checkout-booking', protect, requireRole('customer'), checkoutBooking);
router.post('/create-checkout-session', protect, requireRole('provider'), createSubscriptionCheckout);
router.post('/billing-portal', protect, requireRole('provider'), createBillingPortal);
router.post('/verify-session', protect, verifyCheckoutSession);
router.get('/me', protect, getMyPayments);

export default router;
