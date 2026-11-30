// Applies confirmed Stripe events to our database.
// Every function here is idempotent: Stripe may deliver the same event more than
// once, and the success page may also ask us to verify a session that the
// webhook already handled.
import type Stripe from 'stripe';
import Booking from '../models/Booking';
import Provider from '../models/Provider';
import Payment from '../models/Payment';
import Subscription from '../models/Subscription';
import { getStripe, fromCents, getCommissionPercent, toCents } from '../config/stripe';
import { FREE_PLAN_SERVICE_LIMIT } from '../config/env';
import { emitToBooking } from '../socket';

// Subscription statuses that keep Pro features on. past_due is a grace period
// while Stripe retries the card; Stripe moves it to canceled/unpaid if retries fail.
const PRO_STATUSES = ['active', 'trialing', 'past_due'];

export const splitBookingAmount = (amountCents: number) => {
  const feeCents = Math.round((amountCents * getCommissionPercent()) / 100);
  return { platformFee: fromCents(feeCents), providerAmount: fromCents(amountCents - feeCents) };
};

const idOf = (v: string | { id: string } | null | undefined) =>
  !v ? undefined : typeof v === 'string' ? v : v.id;

export type BookingPaymentResult =
  | { ok: true; status: 'paid' | 'already_paid' | 'refunded' }
  | { ok: false; reason: string };

// Called for checkout.session.completed (mode=payment, metadata.type=booking).
export const applyBookingCheckout = async (
  session: Stripe.Checkout.Session
): Promise<BookingPaymentResult> => {
  if (session.metadata?.type !== 'booking') return { ok: false, reason: 'not a booking session' };
  if (session.payment_status !== 'paid') return { ok: false, reason: 'payment not completed' };

  const booking = await Booking.findById(session.metadata.bookingId);
  if (!booking) return { ok: false, reason: 'booking not found' };

  const existing = await Payment.findOne({ stripeRef: session.id });
  if (existing) return { ok: true, status: existing.status === 'refunded' ? 'refunded' : 'already_paid' };

  const amountCents = session.amount_total ?? 0;
  const paymentIntentId = idOf(session.payment_intent as any);
  const { platformFee, providerAmount } = splitBookingAmount(amountCents);

  // Create the payment record first; the unique stripeRef stops double-processing.
  let payment: any;
  try {
    payment = await Payment.create({
      type: 'booking',
      booking: booking._id,
      customer: booking.customer,
      provider: booking.provider,
      amount: fromCents(amountCents),
      platformFee,
      providerAmount,
      currency: session.currency || 'usd',
      stripeRef: session.id,
      paymentIntentId: paymentIntentId ?? null,
    });
  } catch (err: any) {
    if (err?.code === 11000) return { ok: true, status: 'already_paid' };
    throw err;
  }

  // Only an Accepted booking can become Paid, and only if the amount matches.
  const amountMatches = amountCents === toCents(booking.price);
  const updated = amountMatches
    ? await Booking.findOneAndUpdate(
        { _id: booking._id, status: 'Accepted' },
        {
          $set: {
            status: 'Paid',
            paidAt: new Date(),
            platformFee,
            providerEarnings: providerAmount,
            stripeSessionId: session.id,
          },
          $push: { statusHistory: { status: 'Paid', by: booking.customer, at: new Date() } },
        },
        { returnDocument: 'after' }
      )
    : null;

  if (updated) {
    emitToBooking(String(updated._id), 'booking_status', { bookingId: updated._id, status: 'Paid' });
    return { ok: true, status: 'paid' };
  }

  // The booking was cancelled (or changed) while the customer was paying, or the
  // amount doesn't match. Give the money back instead of keeping it.
  if (paymentIntentId) {
    const refund = await getStripe().refunds.create({ payment_intent: paymentIntentId });
    payment.status = 'refunded';
    payment.refundId = refund.id;
    await payment.save();
    await Booking.updateOne({ _id: booking._id }, { $set: { refundedAt: new Date() } });
  }
  return { ok: true, status: 'refunded' };
};

// Fully refunds a paid booking (used when an admin cancels it after payment).
export const refundBooking = async (bookingId: any) => {
  const payment = await Payment.findOne({ booking: bookingId, type: 'booking', status: 'succeeded' });
  if (!payment?.paymentIntentId) return null;
  const refund = await getStripe().refunds.create({ payment_intent: payment.paymentIntentId });
  payment.status = 'refunded';
  payment.refundId = refund.id;
  await payment.save();
  await Booking.updateOne({ _id: bookingId }, { $set: { refundedAt: new Date() } });
  return refund;
};

// Switches a provider between free and pro, hiding or restoring extra services.
export const setProviderPlan = async (providerId: any, plan: 'free' | 'pro', expiresAt?: Date) => {
  const provider = await Provider.findById(providerId);
  if (!provider) return null;

  if (plan === 'pro') {
    provider.skills = [...new Set([...provider.skills, ...(provider.inactiveSkills || [])])];
    provider.inactiveSkills = [];
  } else if (provider.skills.length > FREE_PLAN_SERVICE_LIMIT) {
    const extra = provider.skills.slice(FREE_PLAN_SERVICE_LIMIT);
    provider.skills = provider.skills.slice(0, FREE_PLAN_SERVICE_LIMIT);
    provider.inactiveSkills = [...new Set([...(provider.inactiveSkills || []), ...extra])];
  }
  provider.plan = plan;
  provider.planExpiresAt = expiresAt ?? null;
  await provider.save();
  return provider;
};

// Called for customer.subscription.created / updated / deleted, and after a
// subscription Checkout completes.
export const applySubscription = async (sub: Stripe.Subscription) => {
  const customerId = idOf(sub.customer as any)!;
  const provider =
    (sub.metadata?.providerId && (await Provider.findById(sub.metadata.providerId))) ||
    (await Provider.findOne({ stripeCustomerId: customerId }));
  if (!provider) return null;

  // In current Stripe API versions the billing period lives on the subscription item.
  const periodEnd = (sub as any).items?.data?.[0]?.current_period_end ?? (sub as any).current_period_end;
  const currentPeriodEnd = periodEnd ? new Date(periodEnd * 1000) : undefined;
  const isPro = PRO_STATUSES.includes(sub.status);

  await Subscription.findOneAndUpdate(
    { stripeSubscriptionId: sub.id },
    {
      provider: provider._id,
      stripeCustomerId: customerId,
      stripeSubscriptionId: sub.id,
      planTier: isPro ? 'pro' : 'free',
      status: sub.status,
      currentPeriodEnd,
      cancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
    },
    { upsert: true }
  );

  if (!provider.stripeCustomerId) {
    provider.stripeCustomerId = customerId;
    await provider.save();
  }

  // A provider with another live subscription stays Pro even if this one ended.
  if (!isPro) {
    const other = await Subscription.findOne({
      provider: provider._id,
      stripeSubscriptionId: { $ne: sub.id },
      status: { $in: PRO_STATUSES },
    });
    if (other) return provider;
  }

  return setProviderPlan(provider._id, isPro ? 'pro' : 'free', currentPeriodEnd);
};

// Called for invoice.paid: records Pro plan revenue for the admin dashboard.
export const recordSubscriptionInvoice = async (invoice: Stripe.Invoice) => {
  if (!invoice.amount_paid) return;
  const customerId = idOf(invoice.customer as any);
  const provider = customerId ? await Provider.findOne({ stripeCustomerId: customerId }) : null;
  await Payment.updateOne(
    { stripeRef: invoice.id },
    {
      $setOnInsert: {
        type: 'subscription',
        provider: provider?._id,
        customer: provider?.user,
        amount: fromCents(invoice.amount_paid),
        platformFee: fromCents(invoice.amount_paid),
        providerAmount: 0,
        currency: invoice.currency,
        stripeRef: invoice.id,
      },
    },
    { upsert: true }
  );
};
