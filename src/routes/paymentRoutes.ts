import express, { Request, Response } from 'express';
import Stripe from 'stripe';

const router = express.Router();

// Initialize Stripe with a dummy key if env is not set for MVP
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY || 'sk_test_dummy_key', {
  apiVersion: '2026-07-29.dahlia',
});

router.post('/create-checkout-session', async (req: Request, res: Response): Promise<void> => {
  try {
    const { priceId, providerId } = req.body;

    const session = await stripe.checkout.sessions.create({
      payment_method_types: ['card'],
      line_items: [
        {
          price: priceId, // Replace with actual Stripe Price ID
          quantity: 1,
        },
      ],
      mode: 'subscription',
      success_url: `http://localhost:3000/dashboard/provider?session_id={CHECKOUT_SESSION_ID}&success=true`,
      cancel_url: `http://localhost:3000/pricing?canceled=true`,
      metadata: {
        providerId,
      }
    });

    res.json({ id: session.id, url: session.url });
  } catch (error: any) {
    console.error('Stripe Error:', error);
    res.status(500).json({ error: error.message });
  }
});

export default router;
