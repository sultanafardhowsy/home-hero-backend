import { Request, Response } from 'express';
import Booking from '../models/Booking';

export const createBooking = async (req: Request, res: Response): Promise<void> => {
  try {
    const { providerId, serviceId, date, time, address, notes, price } = req.body;
    const customerId = (req as any).user._id;

    const booking = await Booking.create({
      customer: customerId,
      provider: providerId,
      service: serviceId,
      date,
      time,
      address,
      notes,
      price,
    });

    res.status(201).json(booking);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
};

export const getMyBookings = async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = (req as any).user._id;
    const userRole = (req as any).user.role;

    let bookings;
    if (userRole === 'customer') {
      bookings = await Booking.find({ customer: userId }).populate('provider service');
    } else if (userRole === 'provider') {
      // Find the provider document first
      const Provider = require('../models/Provider').default;
      const provider = await Provider.findOne({ user: userId });
      if (provider) {
        bookings = await Booking.find({ provider: provider._id }).populate('customer service');
      } else {
        bookings = [];
      }
    }

    res.json(bookings);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
};
