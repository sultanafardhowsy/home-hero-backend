// Fixed-window rate limits stored in MongoDB, so they hold across serverless
// instances. Limits are off in tests unless a test turns them on.
import type { NextFunction, Request, Response } from 'express';
import RateLimit from '../models/RateLimit';
import { getUser } from '../middleware/authMiddleware';

const enabled = () => process.env.NODE_ENV !== 'test' || process.env.FORCE_RATE_LIMITS === '1';

/**
 * The caller's IP. Vercel sets x-real-ip / x-forwarded-for itself (clients can't
 * override them there); locally we fall back to the socket address.
 */
export const clientIp = (req: Request) =>
  String(req.headers['x-real-ip'] || String(req.headers['x-forwarded-for'] || '').split(',')[0] || req.ip || 'unknown').trim();

/** Adds one to a counter and returns the new count within the current window. */
export const hit = async (key: string, windowMs: number): Promise<number> => {
  const now = new Date();
  // Start a fresh window if the old one has ended (TTL cleanup can lag a minute).
  await RateLimit.deleteOne({ _id: key, expiresAt: { $lte: now } });
  try {
    const doc = await RateLimit.findOneAndUpdate(
      { _id: key },
      { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date(now.getTime() + windowMs) } },
      { upsert: true, returnDocument: 'after' }
    ).lean();
    return doc?.count ?? 1;
  } catch (err: any) {
    // Two first hits at once: one insert wins, retry once.
    if (err?.code === 11000) return hit(key, windowMs);
    throw err;
  }
};

/** Current count for a key (0 if none or expired). */
export const peek = async (key: string): Promise<number> => {
  const doc = await RateLimit.findOne({ _id: key, expiresAt: { $gt: new Date() } }).lean();
  return doc?.count ?? 0;
};

export const clear = (key: string) => RateLimit.deleteOne({ _id: key });

const TOO_MANY = { code: 'RATE_LIMITED', message: 'Too many requests. Please wait a little and try again.' };

/**
 * Express middleware: at most `max` requests per window, counted per IP or per
 * signed-in user. Never blocks a request because the counter store failed.
 */
export const rateLimit =
  (name: string, { max, windowMs, by = 'ip' }: { max: number; windowMs: number; by?: 'ip' | 'user' }) =>
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (!enabled()) return next();
    try {
      const who = by === 'user' ? String(getUser(req)?._id || clientIp(req)) : clientIp(req);
      const count = await hit(`${name}:${who}`, windowMs);
      if (count > max) {
        res.setHeader('Retry-After', String(Math.ceil(windowMs / 1000)));
        res.status(429).json(TOO_MANY);
        return;
      }
    } catch (err: any) {
      console.error('Rate limit check failed:', err?.message || err);
    }
    next();
  };

export const rateLimitsEnabled = enabled;
