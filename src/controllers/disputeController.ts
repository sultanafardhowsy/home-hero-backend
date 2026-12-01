// Disputes: a customer reports a problem with a job instead of confirming it
// (or when the provider didn't come). The booking becomes "Disputed", which stops
// automatic confirmation and the provider's payout. The provider can respond; an
// admin resolves it by releasing the payment or refunding the customer.
import { Request, Response } from 'express';
import mongoose from 'mongoose';
import Booking from '../models/Booking';
import Dispute, { DISPUTE_REASONS } from '../models/Dispute';
import Provider from '../models/Provider';
import User from '../models/User';
import { getUser } from '../middleware/authMiddleware';
import { notifyProvider, notifyUser } from '../services/notificationService';
import { audit } from '../services/auditService';
import { refundBooking } from '../services/paymentService';
import { bookingStart } from '../services/scheduleService';
import { emitToBooking } from '../socket';

const notifyAdmins = async (input: { type: string; title: string; body: string; link: string }) => {
  const admins = await User.find({ role: 'admin', suspended: { $ne: true } }).select('_id').lean();
  await Promise.all(admins.map((a) => notifyUser(a._id, input)));
};

/** Whether the customer may report a problem with this booking now. */
export const canDispute = (booking: any, now = new Date()) => {
  if (booking.status === 'Awaiting Confirmation') return true;
  // Paid but the provider never finished: allowed once the job should have started.
  if (['Paid', 'On the Way', 'In Progress'].includes(booking.status)) return bookingStart(booking).getTime() <= now.getTime();
  return false;
};

// POST /api/bookings/:id/dispute  { reason, description }  (the booking's customer)
export const openDispute = async (req: Request, res: Response): Promise<void> => {
  const user = getUser(req);
  if (!mongoose.isValidObjectId(req.params.id)) {
    res.status(400).json({ message: 'Invalid booking id' });
    return;
  }
  const booking = await Booking.findById(req.params.id);
  if (!booking || String(booking.customer) !== String(user._id)) {
    res.status(404).json({ message: 'Booking not found' });
    return;
  }
  const reason = String(req.body.reason || '');
  const description = String(req.body.description || '').trim();
  if (!(DISPUTE_REASONS as readonly string[]).includes(reason)) {
    res.status(400).json({ message: 'Choose what went wrong' });
    return;
  }
  if (description.length < 10) {
    res.status(400).json({ message: 'Please describe the problem (at least 10 characters)' });
    return;
  }
  if (!canDispute(booking)) {
    res.status(409).json({ code: 'CANNOT_DISPUTE', message: 'You can report a problem once the job is done or its start time has passed' });
    return;
  }

  const from = booking.status;
  const updated = await Booking.findOneAndUpdate(
    { _id: booking._id, status: from },
    { $set: { status: 'Disputed' }, $push: { statusHistory: { status: 'Disputed', by: user._id, at: new Date() } } },
    { returnDocument: 'after' }
  );
  if (!updated) {
    res.status(409).json({ message: 'Booking was updated by someone else, please refresh' });
    return;
  }
  let dispute;
  try {
    dispute = await Dispute.create({
      booking: booking._id,
      customer: user._id,
      provider: booking.provider,
      reason: reason as (typeof DISPUTE_REASONS)[number],
      description: description.slice(0, 2000),
      previousStatus: from,
    });
  } catch (err: any) {
    // Put the booking back if the dispute couldn't be saved (e.g. one already exists).
    await Booking.updateOne({ _id: booking._id, status: 'Disputed' }, { $set: { status: from }, $pop: { statusHistory: 1 } });
    if (err?.code === 11000) {
      res.status(409).json({ message: 'A problem was already reported for this booking' });
      return;
    }
    throw err;
  }

  const title = booking.snapshot?.title || 'a job';
  emitToBooking(String(booking._id), 'booking_status', { bookingId: booking._id, status: 'Disputed' });
  await notifyProvider(booking.provider, {
    type: 'dispute',
    title: 'A customer reported a problem',
    body: `${user.name} reported a problem with ${title}. Please respond.`,
    link: '/dashboard/provider',
  });
  await notifyAdmins({ type: 'dispute', title: 'New dispute', body: `${user.name} reported a problem with ${title}.`, link: '/dashboard/admin?tab=disputes' });
  res.status(201).json(dispute);
};

/** Loads a booking's dispute if the user is its customer, provider or an admin. */
const loadDispute = async (req: Request) => {
  const user = getUser(req);
  if (!mongoose.isValidObjectId(req.params.id)) return null;
  const dispute = await Dispute.findOne({ booking: String(req.params.id) as any });
  if (!dispute) return null;
  if (user.role === 'admin' || String(dispute.customer) === String(user._id)) return { dispute, user, as: user.role };
  if (user.role === 'provider') {
    const provider = await Provider.findOne({ user: user._id }).select('_id');
    if (provider && String(provider._id) === String(dispute.provider)) return { dispute, user, as: 'provider' as const };
  }
  return null;
};

// GET /api/bookings/:id/dispute  (customer, provider, admin)
export const getDispute = async (req: Request, res: Response): Promise<void> => {
  const found = await loadDispute(req);
  if (!found) {
    res.status(404).json({ message: 'Dispute not found' });
    return;
  }
  res.json(found.dispute);
};

// PATCH /api/bookings/:id/dispute/response  { response }  (the provider, while open)
export const respondToDispute = async (req: Request, res: Response): Promise<void> => {
  const found = await loadDispute(req);
  if (!found || found.as !== 'provider') {
    res.status(404).json({ message: 'Dispute not found' });
    return;
  }
  const { dispute } = found;
  const response = String(req.body.response || '').trim();
  if (dispute.status !== 'open') {
    res.status(409).json({ message: 'This dispute is already resolved' });
    return;
  }
  if (response.length < 5) {
    res.status(400).json({ message: 'Please write your side of the story' });
    return;
  }
  dispute.providerResponse = response.slice(0, 2000);
  dispute.respondedAt = new Date();
  await dispute.save();
  await notifyAdmins({ type: 'dispute', title: 'Provider responded to a dispute', body: response.slice(0, 140), link: '/dashboard/admin?tab=disputes' });
  res.json(dispute);
};

// ---------------- admin ----------------

// GET /api/admin/disputes?status=open|resolved  (admin)
export const listDisputes = async (req: Request, res: Response): Promise<void> => {
  const status = req.query.status === 'resolved' ? 'resolved' : 'open';
  const disputes = await Dispute.find({ status })
    .sort({ createdAt: status === 'open' ? 1 : -1 })
    .limit(100)
    .populate('customer', 'name email phone')
    .populate({ path: 'provider', select: 'businessName user', populate: { path: 'user', select: 'name email phone' } })
    .populate('booking', 'snapshot price date time address status paymentStatus paidAt startsAt statusHistory workDoneAt')
    .lean();
  res.json(disputes);
};

// PATCH /api/admin/disputes/:id/resolve  { outcome: 'release' | 'refund', refundPercent, note }  (admin)
export const resolveDispute = async (req: Request, res: Response): Promise<void> => {
  const admin = getUser(req);
  if (!mongoose.isValidObjectId(req.params.id)) {
    res.status(400).json({ message: 'Invalid dispute id' });
    return;
  }
  const outcome = req.body.outcome;
  const percent = outcome === 'refund' ? Number(req.body.refundPercent ?? 100) : 0;
  const note = String(req.body.note || '').trim().slice(0, 2000);
  if (outcome !== 'release' && outcome !== 'refund') {
    res.status(400).json({ message: 'Outcome must be release or refund' });
    return;
  }
  if (outcome === 'refund' && (!Number.isInteger(percent) || percent < 1 || percent > 100)) {
    res.status(400).json({ message: 'Refund must be between 1 and 100 percent' });
    return;
  }
  if (!note) {
    res.status(400).json({ message: 'Add a short note explaining the decision' });
    return;
  }

  // Claim the dispute first so two admins can't resolve it twice.
  const dispute = await Dispute.findOneAndUpdate(
    { _id: req.params.id, status: 'open' },
    { $set: { status: 'resolved', outcome, refundPercent: percent, adminNote: note, resolvedBy: admin._id, resolvedAt: new Date() } },
    { returnDocument: 'after' }
  );
  if (!dispute) {
    res.status(409).json({ message: 'This dispute is already resolved' });
    return;
  }

  const now = new Date();
  const booking = await Booking.findById(dispute.booking);
  let refundError: string | undefined;
  if (booking) {
    if (outcome === 'release') {
      // The job counts as done: the provider's payout becomes due.
      await Booking.updateOne(
        { _id: booking._id },
        { $set: { status: 'Completed', completedAt: now }, $push: { statusHistory: { status: 'Completed', by: admin._id, at: now } } }
      );
    } else {
      await Booking.updateOne(
        { _id: booking._id },
        {
          $set: { status: 'Cancelled', cancelledBy: 'admin', cancelReason: note.slice(0, 500) },
          $unset: { slotKey: '' },
          $push: { statusHistory: { status: 'Cancelled', by: admin._id, at: now } },
        }
      );
      if (booking.paidAt && !booking.refundedAt) {
        try {
          await refundBooking(booking._id, percent);
        } catch (err: any) {
          console.error('Dispute refund failed:', err?.message || err);
          refundError = 'Dispute resolved, but the refund failed. Refund it from the Stripe dashboard.';
        }
      }
    }
    emitToBooking(String(booking._id), 'booking_status', { bookingId: booking._id, status: outcome === 'release' ? 'Completed' : 'Cancelled' });
  }

  const title = booking?.snapshot?.title || 'your job';
  const customerBody =
    outcome === 'release'
      ? `We reviewed your report about ${title} and released the payment to the provider. ${note}`
      : `We reviewed your report about ${title}. A ${percent}% refund has been issued. ${note}`;
  const providerBody =
    outcome === 'release'
      ? `The dispute about ${title} was resolved in your favour. ${note}`
      : `The dispute about ${title} was resolved with a ${percent}% refund to the customer. ${note}`;
  await notifyUser(dispute.customer, { type: 'dispute', title: 'Your dispute was resolved', body: customerBody, link: '/dashboard/customer' });
  await notifyProvider(dispute.provider, { type: 'dispute', title: 'A dispute was resolved', body: providerBody, link: '/dashboard/provider' });
  await audit(req, 'dispute.resolve', { type: 'booking', id: dispute.booking }, outcome === 'release' ? 'Released payment to provider' : `Refunded ${percent}%`, {
    disputeId: String(dispute._id),
    outcome,
    refundPercent: percent,
    note,
  });
  res.json(refundError ? { ...dispute.toObject(), refundError } : dispute);
};
