import { Request, Response } from 'express';
import mongoose from 'mongoose';
import type Stripe from 'stripe';
import Booking from '../models/Booking';
import Provider from '../models/Provider';
import Service from '../models/Service';
import Payment from '../models/Payment';
import { getUser } from '../middleware/authMiddleware';
import { getClientUrl } from '../config/env';
import { CURRENCY, getProPriceId, getStripe, getWebhookSecret, toCents } from '../config/stripe';
import {
  applyBookingCheckout,
  applySubscription,
  recordSubscriptionInvoice,
} from '../services/paymentService';

const stripeError = (res: Response, error: any) => {
  console.error('Stripe error:', error?.message || error);
  res.status(502).json({ message: 'Payment provider error, please try again' });
};

// POST /api/payments/checkout-booking { bookingId }  (customer)
// Starts Stripe Checkout for a booking the provider has accepted.
export const checkoutBooking = async (req: Request, res: Response): Promise<void> => {
  const user = getUser(req);
  const { bookingId } = req.body;
  if (!mongoose.isValidObjectId(bookingId)) {
    res.status(400).json({ message: 'Valid bookingId is required' });
    return;
  }

  const booking = await Booking.findById(bookingId);
  if (!booking || String(booking.customer) !== String(user._id)) {
    res.status(404).json({ message: 'Booking not found' });
    return;
  }
  if (booking.status !== 'Accepted') {
    res.status(409).json({
      message:
        booking.status === 'Pending'
          ? 'You can pay once the provider accepts your request'
          : `This booking is ${booking.status} and cannot be paid`,
    });
    return;
  }

  const [service, provider] = await Promise.all([
    Service.findById(booking.service),
    Provider.findById(booking.provider),
  ]);
  const clientUrl = getClientUrl();

  try {
    const session = await getStripe().checkout.sessions.create({
      mode: 'payment',
      customer_email: user.email,
      client_reference_id: String(booking._id),
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: CURRENCY,
            unit_amount: toCents(booking.price),
            product_data: {
              name: `${service?.name || 'Home service'} by ${provider?.businessName || 'Home Hero provider'}`,
              description: `${new Date(booking.date).toDateString()} at ${booking.time}`,
            },
          },
        },
      ],
      metadata: { type: 'booking', bookingId: String(booking._id), customerId: String(user._id) },
      payment_intent_data: { metadata: { type: 'booking', bookingId: String(booking._id) } },
      // Sessions expire after 30 minutes so a stale page can't pay an old booking.
      expires_at: Math.floor(Date.now() / 1000) + 30 * 60,
      success_url: `${clientUrl}/dashboard/customer?success=true&booking_id=${booking._id}&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${clientUrl}/dashboard/customer?canceled=true&booking_id=${booking._id}`,
    });

    booking.stripeSessionId = session.id;
    await booking.save();
    res.json({ id: session.id, url: session.url });
  } catch (error) {
    stripeError(res, error);
  }
};

// POST /api/payments/create-checkout-session  (provider)
// Starts a Stripe subscription for the Pro plan. The price is set on the server;
// any priceId / providerId sent by the client is ignored.
export const createSubscriptionCheckout = async (req: Request, res: Response): Promise<void> => {
  const user = getUser(req);
  const provider = await Provider.findOne({ user: user._id });
  if (!provider) {
    res.status(404).json({ message: 'Provider profile not found' });
    return;
  }
  if (provider.plan === 'pro') {
    res.status(409).json({ code: 'ALREADY_PRO', message: 'You are already on the Pro plan. Use Manage billing to change it.' });
    return;
  }

  const clientUrl = getClientUrl();
  try {
    const stripe = getStripe();
    // Create the Stripe customer up front so later invoice events can find this provider.
    if (!provider.stripeCustomerId) {
      const customer = await stripe.customers.create({
        email: user.email,
        name: provider.businessName,
        metadata: { providerId: String(provider._id), userId: String(user._id) },
      });
      provider.stripeCustomerId = customer.id;
      await provider.save();
    }

    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      customer: provider.stripeCustomerId,
      client_reference_id: String(provider._id),
      line_items: [{ price: getProPriceId(), quantity: 1 }],
      metadata: { type: 'subscription', providerId: String(provider._id), userId: String(user._id) },
      subscription_data: { metadata: { providerId: String(provider._id) } },
      success_url: `${clientUrl}/dashboard/provider?success=true&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${clientUrl}/pricing?canceled=true`,
    });
    res.json({ id: session.id, url: session.url });
  } catch (error) {
    stripeError(res, error);
  }
};

// POST /api/payments/billing-portal  (provider) — manage card / cancel Pro
export const createBillingPortal = async (req: Request, res: Response): Promise<void> => {
  const user = getUser(req);
  const provider = await Provider.findOne({ user: user._id });
  if (!provider?.stripeCustomerId) {
    res.status(404).json({ message: 'No billing account yet. Subscribe to Pro first.' });
    return;
  }
  try {
    const portal = await getStripe().billingPortal.sessions.create({
      customer: provider.stripeCustomerId,
      return_url: `${getClientUrl()}/dashboard/provider`,
    });
    res.json({ url: portal.url });
  } catch (error) {
    stripeError(res, error);
  }
};

// POST /api/payments/verify-session { sessionId }  (logged in)
// Called by the success page. Checks the session with Stripe directly, so it is
// safe to trust, and applies it the same way the webhook does. Useful when
// webhooks aren't reachable (e.g. local development without the Stripe CLI).
export const verifyCheckoutSession = async (req: Request, res: Response): Promise<void> => {
  const user = getUser(req);
  const sessionId = String(req.body.sessionId || '');
  if (!sessionId.startsWith('cs_')) {
    res.status(400).json({ message: 'Valid sessionId is required' });
    return;
  }

  let session: Stripe.Checkout.Session;
  try {
    session = await getStripe().checkout.sessions.retrieve(sessionId);
  } catch (error) {
    stripeError(res, error);
    return;
  }

  const meta = session.metadata || {};
  const ownerId = meta.type === 'booking' ? meta.customerId : meta.userId;
  if (ownerId !== String(user._id)) {
    res.status(404).json({ message: 'Session not found' });
    return;
  }

  try {
    if (meta.type === 'booking') {
      const result = await applyBookingCheckout(session);
      const booking = await Booking.findById(meta.bookingId).select('status paidAt');
      res.json({ type: 'booking', result, booking });
      return;
    }
    if (meta.type === 'subscription' && session.status === 'complete' && session.subscription) {
      const sub = await getStripe().subscriptions.retrieve(String((session.subscription as any).id || session.subscription));
      const provider = await applySubscription(sub);
      res.json({ type: 'subscription', plan: provider?.plan ?? 'free' });
      return;
    }
    res.json({ type: meta.type, result: { ok: false, reason: 'payment not completed' } });
  } catch (error: any) {
    console.error('verify-session error:', error);
    res.status(500).json({ message: 'Could not verify payment' });
  }
};

// GET /api/payments/me  (customer: what I paid, provider: what I earned)
export const getMyPayments = async (req: Request, res: Response): Promise<void> => {
  const user = getUser(req);
  let filter: Record<string, unknown>;
  if (user.role === 'provider') {
    const provider = await Provider.findOne({ user: user._id });
    filter = { provider: provider?._id, type: 'booking' };
  } else {
    filter = { customer: user._id, type: 'booking' };
  }
  const payments = await Payment.find(filter)
    .sort({ createdAt: -1 })
    .limit(100)
    .populate({ path: 'booking', select: 'date time status service', populate: { path: 'service', select: 'name' } });

  const succeeded = payments.filter((p) => p.status === 'succeeded');
  res.json({
    payments,
    totals:
      user.role === 'provider'
        ? { earned: succeeded.reduce((s, p) => s + (p.providerAmount || 0), 0) }
        : { spent: succeeded.reduce((s, p) => s + p.amount, 0) },
  });
};

// POST /api/payments/webhook  (Stripe only — mounted with a raw body parser)
export const stripeWebhook = async (req: Request, res: Response): Promise<void> => {
  let event: Stripe.Event;
  try {
    event = getStripe().webhooks.constructEvent(
      req.body as Buffer,
      req.headers['stripe-signature'] as string,
      getWebhookSecret()
    );
  } catch (err: any) {
    res.status(400).send(`Webhook signature verification failed: ${err.message}`);
    return;
  }

  try {
    switch (event.type) {
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded': {
        const session = event.data.object as Stripe.Checkout.Session;
        if (session.metadata?.type === 'booking') {
          await applyBookingCheckout(session);
        } else if (session.mode === 'subscription' && session.subscription) {
          const subId = typeof session.subscription === 'string' ? session.subscription : session.subscription.id;
          await applySubscription(await getStripe().subscriptions.retrieve(subId));
        }
        break;
      }
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted':
        await applySubscription(event.data.object as Stripe.Subscription);
        break;
      case 'invoice.paid':
        await recordSubscriptionInvoice(event.data.object as Stripe.Invoice);
        break;
      default:
        break; // Ignore events we don't use.
    }
    res.json({ received: true });
  } catch (error) {
    // A 500 makes Stripe retry later, which is what we want for transient errors.
    console.error(`Webhook ${event.type} failed:`, error);
    res.status(500).json({ message: 'Webhook handler failed' });
  }
};
