import Notification from '../models/Notification';
import Provider from '../models/Provider';
import { emitToUser } from '../socket';

export interface NotificationInput {
  type: string;
  title: string;
  body?: string;
  link?: string;
}

// Saves a notification and pushes it live to the user's open tabs.
// Never throws: a failed notification must not break the action that caused it.
export const notifyUser = async (userId: any, input: NotificationInput) => {
  try {
    if (!userId) return;
    const notification = await Notification.create({ user: userId, ...input });
    emitToUser(String(userId), 'notification', notification);
  } catch (err) {
    console.error('notifyUser failed:', err);
  }
};

export const notifyProvider = async (providerId: any, input: NotificationInput) => {
  try {
    const provider = await Provider.findById(providerId).select('user');
    if (provider) await notifyUser(provider.user, input);
  } catch (err) {
    console.error('notifyProvider failed:', err);
  }
};
