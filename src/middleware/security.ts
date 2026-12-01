import type { NextFunction, Request, Response } from 'express';

/** True if any key in the value (at any depth) starts with "$" or contains "." */
const hasOperatorKey = (value: unknown, depth = 0): boolean => {
  if (depth > 20 || value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some((v) => hasOperatorKey(v, depth + 1));
  return Object.entries(value as Record<string, unknown>).some(
    ([k, v]) => k.startsWith('$') || k.includes('.') || hasOperatorKey(v, depth + 1)
  );
};

/**
 * Rejects request bodies with MongoDB operator keys ({"$gt": ""}, {"a.b": 1}).
 * No endpoint accepts such keys, so they can only be injection attempts.
 */
export const rejectOperatorKeys = (req: Request, res: Response, next: NextFunction): void => {
  if (hasOperatorKey(req.body)) {
    res.status(400).json({ message: 'Invalid request' });
    return;
  }
  next();
};

/** Logs an unexpected error and answers without exposing internal details. */
export const serverError = (res: Response, error: unknown, where = 'request') => {
  console.error(`Unexpected error in ${where}:`, error);
  res.status(500).json({ message: 'Something went wrong. Please try again.' });
};
