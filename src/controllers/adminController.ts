import { serverError } from '../middleware/security';
import { Request, Response } from 'express';
import User from '../models/User';
import Provider from '../models/Provider';
import Booking from '../models/Booking';
import Payment from '../models/Payment';
import { ACTIVE_STATUSES } from './bookingController';
import mongoose from 'mongoose';
import { getUser } from '../middleware/authMiddleware';
import { notifyProvider, notifyUser } from '../services/notificationService';
import { audit } from '../services/auditService';

const round = (n: number) => Math.round(n * 100) / 100;

// GET /api/admin/stats  (admin)
export const getAdminStats = async (req: Request, res: Response): Promise<void> => {
  try {
    const [
      totalUsers,
      totalProviders,
      proProviders,
      activeBookings,
      completedBookings,
      cancelledBookings,
      revenue,
      recentBookings,
    ] = await Promise.all([
      User.countDocuments(),
      Provider.countDocuments(),
      Provider.countDocuments({ plan: { $nin: [null, 'free'] } }),
      Booking.countDocuments({ status: { $in: ACTIVE_STATUSES } }),
      Booking.countDocuments({ status: 'Completed' }),
      Booking.countDocuments({ status: 'Cancelled' }),
      // Money actually kept: refunded payments don't count, and for partly refunded
      // ones only the part that wasn't given back (fees are already reduced on refund).
      Payment.aggregate([
        { $match: { status: { $in: ['succeeded', 'partially_refunded'] } } },
        {
          $group: {
            _id: '$type',
            gross: { $sum: { $subtract: ['$amount', { $ifNull: ['$refundedAmount', 0] }] } },
            platform: { $sum: '$platformFee' },
            providers: { $sum: '$providerAmount' },
          },
        },
      ]),
      Booking.find()
        .sort({ createdAt: -1 })
        .limit(10)
        .populate('customer', 'name email')
        .populate('category', 'key name nameBn icon'),
    ]);

    const byType = (t: string) =>
      revenue.find((r: any) => r._id === t) || { gross: 0, platform: 0, providers: 0 };
    const bookings = byType('booking');
    const subscriptions = byType('subscription');

    res.json({
      totalUsers,
      totalProviders,
      proProviders,
      activeBookings,
      completedBookings,
      cancelledBookings,
      // What the platform earns: booking commission + Pro plan subscriptions.
      totalRevenue: round(bookings.platform + subscriptions.gross),
      commissionRevenue: round(bookings.platform),
      subscriptionRevenue: round(subscriptions.gross),
      // Everything customers paid for bookings, and the providers' share of it.
      grossBookingValue: round(bookings.gross),
      providerEarnings: round(bookings.providers),
      recentBookings,
    });
  } catch (error: any) {
    serverError(res, error, 'admin stats');
  }
};

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// GET /api/admin/users?role=provider&q=name-or-email  (admin)
// Providers come with their profile (plan, verified, payouts) attached.
export const getUsers = async (req: Request, res: Response): Promise<void> => {
  const filter: Record<string, unknown> = {};
  if (req.query.role) filter.role = String(req.query.role);
  if (req.query.q) {
    const re = new RegExp(escapeRegex(String(req.query.q)), 'i');
    filter.$or = [{ name: re }, { email: re }];
  }
  const users = await User.find(filter).select('-password -tokenVersion').sort({ createdAt: -1 }).limit(200).lean();
  const providers = await Provider.find({ user: { $in: users.map((u) => u._id) } })
    .select('user businessName plan verified suspended payoutsEnabled rating reviewCount approvalStatus')
    .lean();
  const byUser = new Map(providers.map((p) => [String(p.user), p]));
  res.json(users.map((u) => ({ ...u, provider: byUser.get(String(u._id)) || null })));
};

// PATCH /api/admin/users/:id  { suspended }  (admin)
export const updateUser = async (req: Request, res: Response): Promise<void> => {
  const admin = getUser(req);
  if (!mongoose.isValidObjectId(req.params.id)) {
    res.status(400).json({ message: 'Invalid user id' });
    return;
  }
  const target = await User.findById(req.params.id);
  if (!target) {
    res.status(404).json({ message: 'User not found' });
    return;
  }
  if (String(target._id) === String(admin._id) || target.role === 'admin') {
    res.status(400).json({ message: 'Admins cannot be suspended here' });
    return;
  }
  if (req.body.suspended === undefined) {
    res.status(400).json({ message: 'Nothing to update' });
    return;
  }

  target.suspended = Boolean(req.body.suspended);
  if (target.suspended) target.tokenVersion = (target.tokenVersion ?? 0) + 1; // end every session now
  await target.save();
  // A suspended provider disappears from search and can't receive new bookings.
  await Provider.updateOne({ user: target._id }, { suspended: target.suspended });
  await notifyUser(target._id, {
    type: 'account',
    title: target.suspended ? 'Account suspended' : 'Account restored',
    body: target.suspended ? 'Please contact support for details.' : 'You can use Home Hero again.',
  });
  await audit(req, target.suspended ? 'user.suspend' : 'user.restore', { type: 'user', id: target._id }, `${target.suspended ? 'Suspended' : 'Restored'} ${target.name} (${target.role})`);
  const { password: _pw, tokenVersion: _v, ...safe } = target.toObject();
  res.json(safe);
};

// PATCH /api/admin/providers/:id  { verified }  (admin) — shows a "Verified" badge
export const updateProvider = async (req: Request, res: Response): Promise<void> => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    res.status(400).json({ message: 'Invalid provider id' });
    return;
  }
  const existing = await Provider.findById(req.params.id).select('approvalStatus');
  if (!existing) {
    res.status(404).json({ message: 'Provider not found' });
    return;
  }
  // The badge means an admin checked their documents, which happens when approving.
  if (req.body.verified && existing.approvalStatus !== 'approved') {
    res.status(409).json({ code: 'NOT_APPROVED', message: 'Approve this provider in the Approvals tab first' });
    return;
  }
  const provider = await Provider.findByIdAndUpdate(
    req.params.id,
    { verified: Boolean(req.body.verified) },
    { returnDocument: 'after' }
  );
  if (!provider) {
    res.status(404).json({ message: 'Provider not found' });
    return;
  }
  await audit(req, provider.verified ? 'provider.verify' : 'provider.unverify', { type: 'provider', id: provider._id }, `${provider.verified ? 'Verified' : 'Removed verified badge from'} ${provider.businessName}`);
  if (provider.verified) {
    await notifyUser(provider.user, {
      type: 'account',
      title: 'You are now verified',
      body: 'Customers will see a Verified badge on your profile.',
      link: '/dashboard/provider',
    });
  }
  res.json(provider);
};

// GET /api/admin/bookings?status=Paid&page=1  (admin)
export const getBookings = async (req: Request, res: Response): Promise<void> => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = 20;
  const filter: Record<string, unknown> = {};
  if (req.query.status) filter.status = String(req.query.status);
  const [total, bookings] = await Promise.all([
    Booking.countDocuments(filter),
    Booking.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate('customer', 'name email')
      .populate('provider', 'businessName')
      .populate('category', 'key name nameBn icon'),
  ]);
  res.json({ bookings, page, totalPages: Math.ceil(total / limit), total });
};

// GET /api/admin/payouts  (admin) — provider earnings waiting for a manual payout
export const getPendingPayouts = async (req: Request, res: Response): Promise<void> => {
  // A provider is due their money once the customer confirmed the job, or kept part
  // of it after a late cancellation.
  const all = await Payment.find({ type: 'booking', status: { $in: ['succeeded', 'partially_refunded'] }, payoutStatus: 'pending' })
    .sort({ createdAt: 1 })
    .populate({ path: 'provider', select: 'businessName user', populate: { path: 'user', select: 'name email' } })
    .populate('booking', 'date status snapshot.title');
  const payments = all.filter((p: any) => ['Completed', 'Cancelled'].includes(p.booking?.status) && (p.providerAmount || 0) > 0);
  const total = payments.reduce((s, p) => s + (p.providerAmount || 0), 0);
  res.json({ payments, total: Math.round(total * 100) / 100 });
};

// PATCH /api/admin/payments/:id/payout  { reference }  (admin) — mark a manual payout as sent
export const markPaidOut = async (req: Request, res: Response): Promise<void> => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    res.status(400).json({ message: 'Invalid payment id' });
    return;
  }
  const payment = await Payment.findOneAndUpdate(
    { _id: req.params.id, payoutStatus: 'pending', status: { $in: ['succeeded', 'partially_refunded'] } },
    {
      payoutStatus: 'paid_out',
      paidOutAt: new Date(),
      payoutReference: req.body.reference ? String(req.body.reference).slice(0, 200) : undefined,
    },
    { returnDocument: 'after' }
  );
  if (!payment) {
    res.status(409).json({ message: 'This payout is not pending' });
    return;
  }
  await notifyProvider(payment.provider, {
    type: 'payout',
    title: 'Payout sent',
    body: `$${payment.providerAmount} has been paid out to you.`,
    link: '/dashboard/provider',
  });
  await audit(req, 'payout.mark_paid', { type: 'payment', id: payment._id }, `Marked $${payment.providerAmount} as paid out`, {
    reference: payment.payoutReference ?? null,
  });
  res.json(payment);
};
