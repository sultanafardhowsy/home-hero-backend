import { Request, Response } from 'express';
import mongoose from 'mongoose';
import type Stripe from 'stripe';
import Booking from '../models/Booking';
import Provider from '../models/Provider';
import SubscriptionPlan from '../models/SubscriptionPlan';
import Subscription from '../models/Subscription';
import Payment from '../models/Payment';
import { getUser } from '../middleware/authMiddleware';
import { getClientUrl } from '../config/env';
import {
  CURRENCY,
  getCommissionPercent,
  getConnectCountry,
  getConnectWebhookSecret,
  getStripe,
  getWebhookSecret,
  toCents,
} from '../config/stripe';
import {
  applyBookingCheckout,
  applySubscription,
  recordSubscriptionInvoice,
  applyConnectAccount,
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

  const [provider] = await Promise.all([
    Provider.findById(booking.provider),
  ]);
  const clientUrl = getClientUrl();

  // If the provider finished Stripe Connect onboarding, Stripe sends them their share
  // automatically and the platform keeps the commission as an application fee.
  // Otherwise the platform collects everything and the admin pays the provider manually.
  const amountCents = toCents(booking.price);
  const commission = getCommissionPercent();
  const useConnect = Boolean(provider?.payoutsEnabled && provider.stripeAccountId);
  const payoutMethod = useConnect ? 'connect' : 'manual';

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
            unit_amount: amountCents,
            product_data: {
              name: `${booking.snapshot?.title || 'Home service'} by ${provider?.businessName || 'Home Hero provider'}`,
              description: `${new Date(booking.date).toDateString()} at ${booking.time}`,
            },
          },
        },
      ],
      // The commission is fixed now, so the split matches the Connect fee even if an admin changes it meanwhile.
      metadata: { type: 'booking', bookingId: String(booking._id), customerId: String(user._id), payoutMethod, commissionPercent: String(commission) },
      payment_intent_data: {
        metadata: { type: 'booking', bookingId: String(booking._id) },
        ...(useConnect
          ? {
              application_fee_amount: Math.round((amountCents * commission) / 100),
              transfer_data: { destination: provider!.stripeAccountId! },
            }
          : {}),
      },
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

// POST /api/payments/create-checkout-session  { plan: 'pro' | 'business' }  (provider)
// Starts a Stripe subscription for a paid plan. The price comes from the plan table on
// the server; any priceId / providerId sent by the client is ignored.
export const createSubscriptionCheckout = async (req: Request, res: Response): Promise<void> => {
  const user = getUser(req);
  const provider = await Provider.findOne({ user: user._id });
  if (!provider) {
    res.status(404).json({ message: 'Provider profile not found' });
    return;
  }
  const planKey = String(req.body.plan || 'pro');
  const plan = await SubscriptionPlan.findOne({ key: planKey, isActive: true });
  if (!plan || plan.priceMonthly <= 0) {
    res.status(400).json({ message: 'Choose a paid plan' });
    return;
  }
  if (!plan.stripePriceId) {
    res.status(503).json({ code: 'PLAN_NOT_CONFIGURED', message: 'This plan is not available for purchase yet.' });
    return;
  }
  // One subscription per provider: changing plans goes through the billing portal,
  // so a provider can never end up paying for two subscriptions.
  const live = await Subscription.exists({ provider: provider._id, status: { $in: ['active', 'trialing', 'past_due', 'incomplete'] } });
  if (live || provider.plan !== 'free') {
    res.status(409).json({ code: 'ALREADY_SUBSCRIBED', message: 'You already have a subscription. Use Manage billing to change your plan.' });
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
      line_items: [{ price: plan.stripePriceId, quantity: 1 }],
      metadata: { type: 'subscription', plan: plan.key, providerId: String(provider._id), userId: String(user._id) },
      subscription_data: { metadata: { providerId: String(provider._id), plan: plan.key } },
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
    .populate({ path: 'booking', select: 'date time status snapshot' });

  // Fully refunded payments don't count; partly refunded ones count what was kept
  // (the provider's share is already reduced when a refund is made).
  const kept = payments.filter((p) => p.status === 'succeeded' || p.status === 'partially_refunded');
  res.json({
    payments,
    totals:
      user.role === 'provider'
        ? {
            earned: kept.reduce((s, p) => s + (p.providerAmount || 0), 0),
            // Earned but not yet paid out by the admin (manual payouts only).
            pendingPayout: kept
              .filter((p) => p.payoutStatus === 'pending')
              .reduce((s, p) => s + (p.providerAmount || 0), 0),
          }
        : { spent: kept.reduce((s, p) => s + p.amount - (p.refundedAmount || 0), 0) },
  });
};

// POST /api/payments/webhook  (Stripe only — mounted with a raw body parser)
export const stripeWebhook = async (req: Request, res: Response): Promise<void> => {
  // Platform events and Connect (connected account) events can be sent to this same
  // URL from two webhook endpoints in Stripe, each with its own signing secret.
  const secrets = [getWebhookSecret(), getConnectWebhookSecret()].filter(Boolean) as string[];
  let event: Stripe.Event | null = null;
  let lastError = '';
  for (const secret of secrets) {
    try {
      event = getStripe().webhooks.constructEvent(
        req.body as Buffer,
        req.headers['stripe-signature'] as string,
        secret
      );
      break;
    } catch (err: any) {
      lastError = err.message;
    }
  }
  if (!event) {
    res.status(400).send(`Webhook signature verification failed: ${lastError}`);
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
      case 'account.updated':
        await applyConnectAccount(event.data.object as Stripe.Account);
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

// ---------- Stripe Connect: automatic payouts to providers ----------

const loadProvider = async (req: Request, res: Response) => {
  const provider = await Provider.findOne({ user: getUser(req)._id });
  if (!provider) res.status(404).json({ message: 'Provider profile not found' });
  return provider;
};

// POST /api/payments/connect/onboard  (provider)
// Creates the provider's Stripe Express account (once) and returns a Stripe-hosted
// onboarding link where they add their bank details and identity information.
export const connectOnboard = async (req: Request, res: Response): Promise<void> => {
  const user = getUser(req);
  const provider = await loadProvider(req, res);
  if (!provider) return;
  const clientUrl = getClientUrl();
  try {
    const stripe = getStripe();
    if (!provider.stripeAccountId) {
      const account = await stripe.accounts.create({
        type: 'express',
        country: getConnectCountry(),
        email: user.email,
        business_profile: { name: provider.businessName, product_description: 'Home services via Home Hero' },
        capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
        metadata: { providerId: String(provider._id), userId: String(user._id) },
      });
      provider.stripeAccountId = account.id;
      await provider.save();
    }
    const link = await stripe.accountLinks.create({
      account: provider.stripeAccountId,
      type: 'account_onboarding',
      refresh_url: `${clientUrl}/dashboard/provider?connect=refresh`,
      return_url: `${clientUrl}/dashboard/provider?connect=return`,
    });
    res.json({ url: link.url });
  } catch (error) {
    stripeError(res, error);
  }
};

// GET /api/payments/connect/status  (provider) — refreshes and returns payout status
export const connectStatus = async (req: Request, res: Response): Promise<void> => {
  const provider = await loadProvider(req, res);
  if (!provider) return;
  if (!provider.stripeAccountId) {
    res.json({ connected: false, payoutsEnabled: false, detailsSubmitted: false });
    return;
  }
  try {
    const account = await getStripe().accounts.retrieve(provider.stripeAccountId);
    await applyConnectAccount(account);
    res.json({
      connected: true,
      payoutsEnabled: Boolean(account.charges_enabled && account.payouts_enabled),
      detailsSubmitted: Boolean(account.details_submitted),
    });
  } catch (error) {
    stripeError(res, error);
  }
};

// POST /api/payments/connect/dashboard  (provider) — link to their Stripe Express dashboard
export const connectDashboard = async (req: Request, res: Response): Promise<void> => {
  const provider = await loadProvider(req, res);
  if (!provider) return;
  if (!provider.stripeAccountId) {
    res.status(409).json({ message: 'Set up payouts first' });
    return;
  }
  try {
    const link = await getStripe().accounts.createLoginLink(provider.stripeAccountId);
    res.json({ url: link.url });
  } catch (error) {
    stripeError(res, error);
  }
};
