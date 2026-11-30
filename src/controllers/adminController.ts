import { Request, Response } from 'express';
import User from '../models/User';
import Provider from '../models/Provider';
import Booking from '../models/Booking';
import Payment from '../models/Payment';
import { ACTIVE_STATUSES } from './bookingController';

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
      Provider.countDocuments({ plan: 'pro' }),
      Booking.countDocuments({ status: { $in: ACTIVE_STATUSES } }),
      Booking.countDocuments({ status: 'Completed' }),
      Booking.countDocuments({ status: 'Cancelled' }),
      // Only payments that were not refunded count as revenue.
      Payment.aggregate([
        { $match: { status: 'succeeded' } },
        {
          $group: {
            _id: '$type',
            gross: { $sum: '$amount' },
            platform: { $sum: '$platformFee' },
            providers: { $sum: '$providerAmount' },
          },
        },
      ]),
      Booking.find()
        .sort({ createdAt: -1 })
        .limit(10)
        .populate('customer', 'name email')
        .populate('service', 'name'),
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
    res.status(500).json({ message: error.message });
  }
};

// GET /api/admin/users?role=provider  (admin)
export const getUsers = async (req: Request, res: Response): Promise<void> => {
  try {
    const filter: Record<string, unknown> = req.query.role ? { role: String(req.query.role) } : {};
    const users = await User.find(filter).select('-password').sort({ createdAt: -1 }).limit(200);
    res.json(users);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
};
