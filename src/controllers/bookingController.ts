import { serverError } from '../middleware/security';
import { Request, Response } from 'express';
import mongoose from 'mongoose';
import Booking, { BookingStatus } from '../models/Booking';
import Provider from '../models/Provider';
import Listing from '../models/Listing';
import { getUser, Role } from '../middleware/authMiddleware';
import { emitToBooking } from '../socket';
import { refundBooking } from '../services/paymentService';
import { notifyProvider, notifyUser } from '../services/notificationService';
import { isVisibleProvider } from '../services/visibility';
import { audit } from '../services/auditService';
import {
  autoConfirmDueJobs,
  autoConfirmHours,
  freeCancelHours,
  getDaySlots,
  lateCancelRefundPercent,
  localToday,
  parseDateOnly,
  refundQuote,
  slotKeyFor,
  slotStart,
} from '../services/scheduleService';

// Tells the other side of the booking what just happened.
const STATUS_MESSAGES: Partial<Record<BookingStatus, { type: string; title: string; body: string }>> = {
  Accepted: { type: 'booking_accepted', title: 'Your request was accepted', body: 'Pay now to confirm the booking.' },
  'On the Way': { type: 'booking_update', title: 'Your provider is on the way', body: 'They will arrive soon.' },
  'In Progress': { type: 'booking_update', title: 'Work has started', body: 'Your provider has started the job.' },
  'Awaiting Confirmation': {
    type: 'booking_done',
    title: 'Your provider finished the job',
    body: 'Please confirm the job is done. It will be confirmed automatically in 3 days.',
  },
  Completed: { type: 'booking_completed', title: 'Job completed', body: 'How did it go? Leave a review.' },
};

const notifyStatusChange = async (booking: any, to: BookingStatus, actingAs: Role, actorName: string, refundPercent = 0) => {
  if (to === 'Cancelled') {
    const refundNote =
      refundPercent >= 100 ? ' A full refund has been issued.' : refundPercent > 0 ? ` A ${refundPercent}% refund has been issued.` : '';
    const input = {
      type: 'booking_cancelled',
      title: actingAs === 'provider' && booking.paidAt == null ? 'Your request was declined' : 'A booking was cancelled',
      body: `${actorName} cancelled the booking${booking.cancelReason ? `: ${booking.cancelReason}` : '.'}${refundNote}`,
    };
    if (actingAs !== 'customer') await notifyUser(booking.customer, { ...input, link: '/dashboard/customer' });
    if (actingAs !== 'provider') await notifyProvider(booking.provider, { ...input, link: '/dashboard/provider' });
    return;
  }
  if (to === 'Completed' && actingAs === 'customer') {
    await notifyProvider(booking.provider, {
      type: 'booking_completed',
      title: 'Job confirmed',
      body: `${actorName} confirmed the job is done.`,
      link: '/dashboard/provider',
    });
    return;
  }
  const msg = STATUS_MESSAGES[to];
  if (msg) await notifyUser(booking.customer, { ...msg, link: '/dashboard/customer' });
};

// Who may move a booking from one status to another.
// 'Paid' is deliberately missing: only the Stripe payment webhook may set it.
const TRANSITIONS: Record<Exclude<Role, 'admin'>, Partial<Record<BookingStatus, BookingStatus[]>>> = {
  // A provider who can't do a paid job may cancel it; the customer gets a full refund.
  provider: {
    Pending: ['Accepted', 'Cancelled'],
    Accepted: ['Cancelled'],
    Paid: ['On the Way', 'In Progress', 'Awaiting Confirmation', 'Cancelled'],
    'On the Way': ['In Progress', 'Awaiting Confirmation', 'Cancelled'],
    'In Progress': ['Awaiting Confirmation'],
  },
  // Customers may cancel until the provider sets off (refund per the policy), and
  // confirm the job once the provider marks it done.
  customer: {
    Pending: ['Cancelled'],
    Accepted: ['Cancelled'],
    Paid: ['Cancelled'],
    'Awaiting Confirmation': ['Completed'],
  },
};

export const canTransition = (role: Role, from: BookingStatus, to: BookingStatus): boolean => {
  if (role === 'admin') {
    if (to === 'Completed') return from === 'Awaiting Confirmation';
    return to === 'Cancelled' && !['Completed', 'Cancelled', 'Disputed'].includes(from);
  }
  return TRANSITIONS[role]?.[from]?.includes(to) ?? false;
};

const ACTIVE_STATUSES: BookingStatus[] = ['Pending', 'Accepted', 'Paid', 'On the Way', 'In Progress', 'Awaiting Confirmation', 'Disputed'];

const populateFor = (role: Role) =>
  role === 'provider'
    ? [
        { path: 'customer', select: 'name email phone' },
        { path: 'category', select: 'key name nameBn icon' },
        { path: 'listing', select: 'images' },
      ]
    : [
        {
          path: 'provider',
          select: 'businessName rating reviewCount serviceArea user',
          populate: { path: 'user', select: 'name' },
        },
        { path: 'category', select: 'key name nameBn icon' },
        { path: 'listing', select: 'images' },
      ];

// Finds the listing for a booking request. New clients send listingId; the
// pre-Phase-A frontend sends providerId + serviceId (a category id), which maps to
// that provider's active listing in the category.
const resolveListing = async (body: any) => {
  if (body.listingId) {
    return mongoose.isValidObjectId(body.listingId) ? Listing.findById(body.listingId).populate('category') : null;
  }
  if (mongoose.isValidObjectId(body.providerId) && mongoose.isValidObjectId(body.serviceId)) {
    return Listing.findOne({ provider: body.providerId, category: body.serviceId, status: 'active' }).populate('category');
  }
  return undefined;
};

// POST /api/bookings  { listingId, date: "YYYY-MM-DD", time: "HH:MM", address, notes }  (customer)
export const createBooking = async (req: Request, res: Response): Promise<void> => {
  const user = getUser(req);
  const { date, time, address, notes } = req.body;

  const listing = await resolveListing(req.body);
  if (listing === undefined) {
    res.status(400).json({ message: 'Choose a service to book' });
    return;
  }
  if (!listing || listing.status !== 'active') {
    res.status(404).json({ message: 'Service not found' });
    return;
  }
  if (!time || !address || !String(address).trim()) {
    res.status(400).json({ message: 'date, time and address are required' });
    return;
  }
  const day = parseDateOnly(date);
  if (!day || day < localToday()) {
    res.status(400).json({ message: 'Please choose today or a future date' });
    return;
  }
  const slot = String(time).slice(0, 5);

  const provider = await Provider.findById(listing.provider);
  if (!provider) {
    res.status(404).json({ message: 'Provider not found' });
    return;
  }
  if (String(provider.user) === String(user._id)) {
    res.status(400).json({ message: 'You cannot book yourself' });
    return;
  }
  if (!isVisibleProvider(provider)) {
    res.status(404).json({ message: 'Service not found' });
    return;
  }
  if (!provider.availability) {
    res.status(409).json({ message: 'This provider is not taking new jobs right now' });
    return;
  }

  // The time must be one of the provider's free slots on that day.
  const slots = await getDaySlots(provider, day);
  if (!slots.some((s) => s.time === slot && s.available)) {
    res.status(409).json({ code: 'SLOT_UNAVAILABLE', message: 'That time is not available. Please choose another slot.' });
    return;
  }

  const duplicate = await Booking.exists({
    customer: user._id,
    listing: listing._id,
    status: { $in: ['Pending', 'Accepted'] },
  });
  if (duplicate) {
    res.status(409).json({ message: 'You already have an open request with this provider for this service' });
    return;
  }

  const category = listing.category as unknown as { _id: unknown; key: string; name: string };
  // Price and details come from the listing, never from the request body, and are
  // copied into a snapshot so later edits to the listing don't change this booking.
  const bookingDate = new Date(`${day}T00:00:00Z`);
  let booking;
  try {
    booking = await Booking.create({
    customer: user._id,
    provider: provider._id,
    listing: listing._id,
    category: category._id as mongoose.Types.ObjectId,
    snapshot: {
      title: listing.title,
      categoryKey: category.key,
      categoryName: category.name,
      price: listing.price,
      priceUnit: listing.priceUnit,
    },
    date: bookingDate,
    time: slot,
    startsAt: slotStart(day, slot),
    slotKey: slotKeyFor(provider._id, day, slot),
    address: String(address).trim().slice(0, 300),
    notes: notes ? String(notes).slice(0, 1000) : null,
    price: listing.price,
    statusHistory: [{ status: 'Pending', by: user._id }],
    });
  } catch (err: any) {
    // Someone else took the slot a moment ago.
    if (err?.code === 11000) {
      res.status(409).json({ code: 'SLOT_UNAVAILABLE', message: 'That time is not available. Please choose another slot.' });
      return;
    }
    throw err;
  }

  await notifyUser(provider.user, {
    type: 'booking_request',
    title: `New ${category.name} request`,
    body: `${user.name} wants you on ${bookingDate.toDateString()} at ${slot}.`,
    link: '/dashboard/provider',
  });
  res.status(201).json(booking);
};

// GET /api/bookings  (customer: own bookings, provider: jobs, admin: all)
export const getMyBookings = async (req: Request, res: Response): Promise<void> => {
  try {
    const user = getUser(req);
    await autoConfirmDueJobs();
    const filter: Record<string, unknown> = {};

    if (user.role === 'customer') {
      filter.customer = user._id;
    } else if (user.role === 'provider') {
      const provider = await Provider.findOne({ user: user._id });
      if (!provider) {
        res.json([]);
        return;
      }
      filter.provider = provider._id;
    }
    if (req.query.status) filter.status = String(req.query.status);

    const bookings = await Booking.find(filter)
      .sort({ createdAt: -1 })
      .populate(populateFor(user.role) as any);
    res.json(bookings);
  } catch (error: any) {
    serverError(res, error, 'bookings');
  }
};

// Loads a booking and works out how the current user relates to it.
const loadForUser = async (req: Request) => {
  const user = getUser(req);
  if (!mongoose.isValidObjectId(req.params.id)) return { error: 400 as const };
  const booking = await Booking.findById(req.params.id);
  if (!booking) return { error: 404 as const };

  let actingAs: Role | null = null;
  if (user.role === 'admin') actingAs = 'admin';
  else if (user.role === 'customer' && String(booking.customer) === String(user._id)) actingAs = 'customer';
  else if (user.role === 'provider') {
    const provider = await Provider.findOne({ user: user._id });
    if (provider && String(provider._id) === String(booking.provider)) actingAs = 'provider';
  }
  if (!actingAs) return { error: 403 as const };
  return { booking, user, actingAs };
};

const sendLoadError = (res: Response, code: 400 | 403 | 404) => {
  const messages = { 400: 'Invalid booking id', 403: 'Forbidden', 404: 'Booking not found' };
  res.status(code).json({ message: messages[code] });
};

// GET /api/bookings/:id  (participants + admin)
export const getBookingById = async (req: Request, res: Response): Promise<void> => {
  try {
    await autoConfirmDueJobs();
    const result = await loadForUser(req);
    if ('error' in result) return sendLoadError(res, result.error!);
    await result.booking.populate(populateFor(result.actingAs) as any);
    res.json(result.booking);
  } catch (error: any) {
    serverError(res, error, 'bookings');
  }
};

// PATCH /api/bookings/:id/status  { status, reason? }
export const updateBookingStatus = async (req: Request, res: Response): Promise<void> => {
  try {
    const result = await loadForUser(req);
    if ('error' in result) return sendLoadError(res, result.error!);
    const { booking, user, actingAs } = result;

    const from = booking.status as BookingStatus;
    let to = req.body.status as BookingStatus;
    // Providers mark a job done; the customer then confirms it. ("Completed" from
    // a provider, as older app versions send it, means the same.)
    if (actingAs === 'provider' && to === 'Completed') to = 'Awaiting Confirmation';

    if (to === 'Paid') {
      res.status(400).json({ message: 'Bookings are marked Paid automatically after Stripe confirms the payment' });
      return;
    }
    if (!canTransition(actingAs, from, to)) {
      res.status(409).json({ message: `Cannot change a ${from} booking to ${to}` });
      return;
    }

    const now = new Date();
    const set: Record<string, unknown> = { status: to };
    const unset: Record<string, ''> = {};
    const quote = to === 'Cancelled' ? refundQuote(booking as any, actingAs, now) : null;
    if (to === 'Cancelled') {
      set.cancelledBy = actingAs;
      if (req.body.reason) set.cancelReason = String(req.body.reason).slice(0, 500);
      unset.slotKey = ''; // frees the time slot
    }
    if (to === 'Awaiting Confirmation') set.workDoneAt = now;
    if (to === 'Completed') set.completedAt = now;

    // Only update if nobody changed the status in the meantime.
    const updated = await Booking.findOneAndUpdate(
      { _id: booking._id, status: from },
      {
        $set: set,
        ...(Object.keys(unset).length ? { $unset: unset } : {}),
        $push: { statusHistory: { status: to, by: user._id, at: now } },
      },
      { returnDocument: 'after' }
    );
    if (!updated) {
      res.status(409).json({ message: 'Booking was updated by someone else, please refresh' });
      return;
    }

    // Cancelling after payment refunds the customer according to the policy.
    let refundError: string | undefined;
    if (quote && quote.refundPercent > 0) {
      try {
        await refundBooking(booking._id, quote.refundPercent);
      } catch (err: any) {
        console.error('Refund failed:', err?.message || err);
        refundError = 'Booking cancelled, but the refund failed. Refund it from the Stripe dashboard.';
      }
    }

    emitToBooking(String(updated._id), 'booking_status', { bookingId: updated._id, status: to });
    await notifyStatusChange(updated, to, actingAs, user.name, quote?.refundPercent ?? 0);
    if (actingAs === 'admin') {
      await audit(req, `booking.${to === 'Cancelled' ? 'cancel' : 'complete'}`, { type: 'booking', id: updated._id }, `${from} → ${to}`, {
        refundPercent: quote?.refundPercent ?? 0,
        reason: req.body.reason ?? null,
      });
    }
    const fresh = quote && quote.refundPercent > 0 ? ((await Booking.findById(updated._id)) ?? updated) : updated;
    res.json(refundError ? { ...fresh.toObject(), refundError } : fresh);
  } catch (error: any) {
    serverError(res, error, 'bookings');
  }
};

// GET /api/bookings/:id/cancellation  — what cancelling now would refund (participants)
export const getCancellationQuote = async (req: Request, res: Response): Promise<void> => {
  const result = await loadForUser(req);
  if ('error' in result) return sendLoadError(res, result.error!);
  const { booking, actingAs } = result;
  const canCancel = canTransition(actingAs, booking.status as BookingStatus, 'Cancelled');
  res.json({ canCancel, ...refundQuote(booking as any, actingAs) });
};

// GET /api/bookings/policy  — the cancellation and confirmation rules, for the UI
export const getBookingPolicy = (_req: Request, res: Response) => {
  res.json({
    freeCancelHours: freeCancelHours(),
    lateCancelRefundPercent: lateCancelRefundPercent(),
    autoConfirmHours: autoConfirmHours(),
  });
};

export { ACTIVE_STATUSES };
