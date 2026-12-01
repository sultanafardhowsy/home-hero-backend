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
import SubscriptionPlan from '../models/SubscriptionPlan';
import { applyPlanLimits, FREE_PLAN_KEY, getPlan } from './entitlementService';
import { emitToBooking } from '../socket';
import { notifyProvider, notifyUser } from './notificationService';

const round2 = (n: number) => Math.round(n * 100) / 100;
/** "$80" or "$12.50" for notification text. */
const dollars = (n: number) => '$' + (Number.isInteger(n) ? String(n) : n.toFixed(2));

/**
 * Refunds all or part of a booking payment. Connect payments also take back the
 * same share of the provider's transfer and the platform fee, so the provider and
 * the platform keep exactly their share of what the customer finally paid.
 */
const refundPayment = async (payment: any, percent = 100) => {
  const connect = payment.payoutMethod === 'connect';
  const full = percent >= 100;
  const amountCents = full ? toCents(payment.amount) : Math.round((toCents(payment.amount) * percent) / 100);
  if (amountCents <= 0) return null;
  const refund = await getStripe().refunds.create({
    payment_intent: payment.paymentIntentId,
    ...(full ? {} : { amount: amountCents }),
    ...(connect ? { reverse_transfer: true, refund_application_fee: true } : {}),
  });
  const refunded = fromCents(amountCents);
  const keep = full ? 0 : (100 - percent) / 100;
  payment.status = full ? 'refunded' : 'partially_refunded';
  payment.refundId = refund.id;
  payment.refundedAmount = refunded;
  payment.platformFee = round2((payment.platformFee || 0) * keep);
  payment.providerAmount = round2((payment.providerAmount || 0) * keep);
  if (full && payment.payoutStatus === 'pending') payment.payoutStatus = 'not_due';
  await payment.save();
  await Booking.updateOne(
    { _id: payment.booking },
    {
      $set: {
        refundedAt: new Date(),
        refundAmount: refunded,
        paymentStatus: full ? 'refunded' : 'partially_refunded',
        platformFee: payment.platformFee,
        providerEarnings: payment.providerAmount,
      },
    }
  );
  await notifyUser(payment.customer, {
    type: 'refund',
    title: 'Refund issued',
    body: full
      ? `Your payment of ${dollars(payment.amount)} has been refunded. It can take 5–10 days to appear.`
      : `${dollars(refunded)} of your ${dollars(payment.amount)} payment has been refunded. It can take 5–10 days to appear.`,
    link: '/dashboard/customer',
  });
  return refund;
};

// Subscription statuses that keep Pro features on. past_due is a grace period
// while Stripe retries the card; Stripe moves it to canceled/unpaid if retries fail.
const PRO_STATUSES = ['active', 'trialing', 'past_due'];

export const splitBookingAmount = (amountCents: number, percent = getCommissionPercent()) => {
  const feeCents = Math.round((amountCents * percent) / 100);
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
  const agreed = Number(session.metadata?.commissionPercent);
  const { platformFee, providerAmount } = splitBookingAmount(
    amountCents,
    Number.isFinite(agreed) && agreed >= 0 && agreed <= 100 ? agreed : getCommissionPercent()
  );
  const payoutMethod = session.metadata?.payoutMethod === 'connect' ? 'connect' : 'manual';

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
      payoutMethod,
      // Connect payments are transferred by Stripe automatically; manual ones wait for the admin.
      payoutStatus: payoutMethod === 'connect' ? 'transferred' : 'pending',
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
            paymentStatus: 'paid',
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
    await notifyProvider(updated.provider, {
      type: 'booking_paid',
      title: 'Booking paid',
      body: `The customer paid $${fromCents(amountCents)}. You earn $${providerAmount} for this job.`,
      link: '/dashboard/provider',
    });
    return { ok: true, status: 'paid' };
  }

  // The booking was cancelled (or changed) while the customer was paying, or the
  // amount doesn't match. Give the money back instead of keeping it.
  if (paymentIntentId) await refundPayment(payment);
  return { ok: true, status: 'refunded' };
};

// Refunds a cancelled booking: `percent` comes from the refund policy (scheduleService).
export const refundBooking = async (bookingId: any, percent = 100) => {
  const payment = await Payment.findOne({ booking: bookingId, type: 'booking', status: 'succeeded' });
  if (!payment?.paymentIntentId) return null;
  return refundPayment(payment, percent);
};

// Called for account.updated and when the provider returns from Stripe onboarding.
// A provider is paid automatically only once Stripe allows both charges and payouts.
export const applyConnectAccount = async (account: Stripe.Account) => {
  const provider = await Provider.findOne({ stripeAccountId: account.id });
  if (!provider) return null;
  const enabled = Boolean(account.charges_enabled && account.payouts_enabled);
  if (provider.payoutsEnabled !== enabled) {
    provider.payoutsEnabled = enabled;
    await provider.save();
    await notifyUser(provider.user, enabled
      ? { type: 'payout', title: 'Payouts are set up', body: 'You will now be paid automatically for every booking.', link: '/dashboard/provider' }
      : { type: 'payout', title: 'Payouts need attention', body: 'Stripe needs more information before it can pay you.', link: '/dashboard/provider' });
  }
  return provider;
};

/**
 * Puts a provider on a plan and applies its service limit through the entitlement
 * service: extra listings are paused (never deleted) on downgrade and the ones
 * paused for the limit come back on upgrade.
 */
export const setProviderPlan = async (providerId: any, planKey: string, expiresAt?: Date) => {
  const provider = await Provider.findById(providerId);
  if (!provider) return null;

  const previous = provider.plan || FREE_PLAN_KEY;
  provider.plan = planKey;
  provider.planExpiresAt = expiresAt ?? null;
  await provider.save();
  const { paused, restored } = await applyPlanLimits(provider._id);

  if (previous !== planKey) {
    const plan = await getPlan(planKey);
    await notifyUser(
      provider.user,
      planKey === FREE_PLAN_KEY
        ? {
            type: 'plan',
            title: 'Your paid plan has ended',
            body: paused ? `${paused} service(s) are paused until you upgrade again.` : 'You are now on the Free plan.',
            link: '/pricing',
          }
        : {
            type: 'plan',
            title: `Welcome to ${plan.name}!`,
            body:
              plan.serviceLimit == null
                ? 'You can now offer unlimited services.'
                : `You can now offer up to ${plan.serviceLimit} services.${restored ? ` ${restored} paused service(s) are live again.` : ''}`,
            link: '/dashboard/provider',
          }
    );
  }
  return provider;
};

/** Which plan a Stripe subscription is for: matched by its Price id, then by metadata. */
const planKeyForSubscription = async (sub: Stripe.Subscription): Promise<string> => {
  const priceId = (sub as any).items?.data?.[0]?.price?.id as string | undefined;
  if (priceId) {
    const plan = await SubscriptionPlan.findOne({ stripePriceId: priceId }).select('key').lean();
    if (plan) return plan.key;
  }
  return sub.metadata?.plan || 'pro';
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
  const isLive = PRO_STATUSES.includes(sub.status);
  const planKey = await planKeyForSubscription(sub);

  await Subscription.findOneAndUpdate(
    { stripeSubscriptionId: sub.id },
    {
      provider: provider._id,
      stripeCustomerId: customerId,
      stripeSubscriptionId: sub.id,
      planTier: planKey,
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

  // A provider with another live subscription keeps that plan even if this one ended.
  if (!isLive) {
    const other = await Subscription.findOne({
      provider: provider._id,
      stripeSubscriptionId: { $ne: sub.id },
      status: { $in: PRO_STATUSES },
    });
    if (other) return setProviderPlan(provider._id, other.planTier || 'pro', other.currentPeriodEnd ?? undefined);
  }

  return setProviderPlan(provider._id, isLive ? planKey : FREE_PLAN_KEY, currentPeriodEnd);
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
