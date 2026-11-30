import { Request, Response } from 'express';
import mongoose from 'mongoose';
import Notification from '../models/Notification';
import { getUser } from '../middleware/authMiddleware';

// GET /api/notifications?unread=true
export const getNotifications = async (req: Request, res: Response): Promise<void> => {
  const user = getUser(req);
  const filter: Record<string, unknown> = { user: user._id };
  if (req.query.unread === 'true') filter.read = false;
  const [notifications, unreadCount] = await Promise.all([
    Notification.find(filter).sort({ createdAt: -1 }).limit(30),
    Notification.countDocuments({ user: user._id, read: false }),
  ]);
  res.json({ notifications, unreadCount });
};

// PATCH /api/notifications/:id/read
export const markRead = async (req: Request, res: Response): Promise<void> => {
  const user = getUser(req);
  if (!mongoose.isValidObjectId(req.params.id)) {
    res.status(400).json({ message: 'Invalid notification id' });
    return;
  }
  await Notification.updateOne({ _id: req.params.id, user: user._id }, { read: true });
  res.json({ ok: true });
};

// PATCH /api/notifications/read-all
export const markAllRead = async (req: Request, res: Response): Promise<void> => {
  const user = getUser(req);
  await Notification.updateMany({ user: user._id, read: false }, { read: true });
  res.json({ ok: true });
};
