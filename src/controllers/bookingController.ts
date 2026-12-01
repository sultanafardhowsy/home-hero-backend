import { Request, Response } from 'express';
import mongoose from 'mongoose';
import Booking, { BookingStatus } from '../models/Booking';
import Provider from '../models/Provider';
import Listing from '../models/Listing';
import { getUser, Role } from '../middleware/authMiddleware';
import { emitToBooking } from '../socket';
import { refundBooking } from '../services/paymentService';
import { notifyProvider, notifyUser } from '../services/notificationService';

// Tells the other side of the booking what just happened.
const STATUS_MESSAGES: Partial<Record<BookingStatus, { type: string; title: string; body: string }>> = {
  Accepted: { type: 'booking_accepted', title: 'Your request was accepted', body: 'Pay now to confirm the booking.' },
  'On the Way': { type: 'booking_update', title: 'Your provider is on the way', body: 'They will arrive soon.' },
  'In Progress': { type: 'booking_update', title: 'Work has started', body: 'Your provider has started the job.' },
  Completed: { type: 'booking_completed', title: 'Job completed', body: 'How did it go? Leave a review.' },
};

const notifyStatusChange = async (booking: any, to: BookingStatus, actingAs: Role, actorName: string) => {
  if (to === 'Cancelled') {
    const input = {
      type: 'booking_cancelled',
      title: actingAs === 'provider' && booking.paidAt == null ? 'Your request was declined' : 'A booking was cancelled',
      body: `${actorName} cancelled the booking${booking.cancelReason ? `: ${booking.cancelReason}` : '.'}${booking.paidAt ? ' A full refund has been issued.' : ''}`,
    };
    if (actingAs !== 'customer') await notifyUser(booking.customer, { ...input, link: '/dashboard/customer' });
    if (actingAs !== 'provider') await notifyProvider(booking.provider, { ...input, link: '/dashboard/provider' });
    return;
  }
  const msg = STATUS_MESSAGES[to];
  if (msg) await notifyUser(booking.customer, { ...msg, link: '/dashboard/customer' });
};

// Who may move a booking from one status to another.
// 'Paid' is deliberately missing: only the Stripe payment webhook may set it.
const TRANSITIONS: Record<Exclude<Role, 'admin'>, Partial<Record<BookingStatus, BookingStatus[]>>> = {
  provider: {
    Pending: ['Accepted', 'Cancelled'],
    Accepted: ['Cancelled'],
    Paid: ['On the Way', 'In Progress', 'Completed'],
    'On the Way': ['In Progress', 'Completed'],
    'In Progress': ['Completed'],
  },
  customer: {
    Pending: ['Cancelled'],
    Accepted: ['Cancelled'],
  },
};

export const canTransition = (role: Role, from: BookingStatus, to: BookingStatus): boolean => {
  if (role === 'admin') return to === 'Cancelled' && !['Completed', 'Cancelled'].includes(from);
  return TRANSITIONS[role]?.[from]?.includes(to) ?? false;
};

const ACTIVE_STATUSES: BookingStatus[] = ['Pending', 'Accepted', 'Paid', 'On the Way', 'In Progress'];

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

const isSameDayOrLater = (d: Date) => {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return d.getTime() >= today.getTime();
};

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

// POST /api/bookings  { listingId, date, time, address, notes }  (customer)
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
  const bookingDate = new Date(date);
  if (!date || Number.isNaN(bookingDate.getTime()) || !isSameDayOrLater(bookingDate)) {
    res.status(400).json({ message: 'Please choose today or a future date' });
    return;
  }

  const provider = await Provider.findById(listing.provider);
  if (!provider) {
    res.status(404).json({ message: 'Provider not found' });
    return;
  }
  if (String(provider.user) === String(user._id)) {
    res.status(400).json({ message: 'You cannot book yourself' });
    return;
  }
  if (!provider.availability || provider.suspended) {
    res.status(409).json({ message: 'This provider is not taking new jobs right now' });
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
  const booking = await Booking.create({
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
    time: String(time).slice(0, 10),
    address: String(address).trim().slice(0, 300),
    notes: notes ? String(notes).slice(0, 1000) : null,
    price: listing.price,
    statusHistory: [{ status: 'Pending', by: user._id }],
  });

  await notifyUser(provider.user, {
    type: 'booking_request',
    title: `New ${category.name} request`,
    body: `${user.name} wants you on ${bookingDate.toDateString()} at ${time}.`,
    link: '/dashboard/provider',
  });
  res.status(201).json(booking);
};

// GET /api/bookings  (customer: own bookings, provider: jobs, admin: all)
export const getMyBookings = async (req: Request, res: Response): Promise<void> => {
  try {
    const user = getUser(req);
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
    res.status(500).json({ message: error.message });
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
    const result = await loadForUser(req);
    if ('error' in result) return sendLoadError(res, result.error!);
    await result.booking.populate(populateFor(result.actingAs) as any);
    res.json(result.booking);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
};

// PATCH /api/bookings/:id/status  { status, reason? }
export const updateBookingStatus = async (req: Request, res: Response): Promise<void> => {
  try {
    const result = await loadForUser(req);
    if ('error' in result) return sendLoadError(res, result.error!);
    const { booking, user, actingAs } = result;

    const to = req.body.status as BookingStatus;
    const from = booking.status as BookingStatus;

    if (to === 'Paid') {
      res.status(400).json({ message: 'Bookings are marked Paid automatically after Stripe confirms the payment' });
      return;
    }
    if (!canTransition(actingAs, from, to)) {
      res.status(409).json({ message: `Cannot change a ${from} booking to ${to}` });
      return;
    }

    const set: Record<string, unknown> = { status: to };
    if (to === 'Cancelled') {
      set.cancelledBy = actingAs;
      if (req.body.reason) set.cancelReason = String(req.body.reason).slice(0, 500);
    }
    if (to === 'Completed') set.completedAt = new Date();

    // Only update if nobody changed the status in the meantime.
    const updated = await Booking.findOneAndUpdate(
      { _id: booking._id, status: from },
      { $set: set, $push: { statusHistory: { status: to, by: user._id, at: new Date() } } },
      { returnDocument: 'after' }
    );
    if (!updated) {
      res.status(409).json({ message: 'Booking was updated by someone else, please refresh' });
      return;
    }

    // Cancelling after payment (admin only) refunds the customer in full.
    let refundError: string | undefined;
    if (to === 'Cancelled' && booking.paidAt) {
      try {
        await refundBooking(booking._id);
      } catch (err: any) {
        console.error('Refund failed:', err?.message || err);
        refundError = 'Booking cancelled, but the refund failed. Refund it from the Stripe dashboard.';
      }
    }

    emitToBooking(String(updated._id), 'booking_status', { bookingId: updated._id, status: to });
    await notifyStatusChange(updated, to, actingAs, user.name);
    res.json(refundError ? { ...updated.toObject(), refundError } : updated);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
};

export { ACTIVE_STATUSES };
