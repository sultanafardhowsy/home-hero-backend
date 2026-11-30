import { Request, Response } from 'express';
import User from '../models/User';
import Provider from '../models/Provider';
import Booking from '../models/Booking';
import { ACTIVE_STATUSES } from './bookingController';

// Statuses where the customer has already paid.
const PAID_STATUSES = ['Paid', 'On the Way', 'In Progress', 'Completed'];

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
      Booking.aggregate([
        { $match: { status: { $in: PAID_STATUSES } } },
        { $group: { _id: null, total: { $sum: '$price' } } },
      ]),
      Booking.find()
        .sort({ createdAt: -1 })
        .limit(10)
        .populate('customer', 'name email')
        .populate('service', 'name'),
    ]);

    res.json({
      totalUsers,
      totalProviders,
      proProviders,
      activeBookings,
      completedBookings,
      cancelledBookings,
      // Total booking value paid by customers (platform commission comes in phase 2).
      totalRevenue: revenue[0]?.total || 0,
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
