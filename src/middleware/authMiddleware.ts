import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import User from '../models/User';
import { getJwtSecret } from '../config/env';

export type Role = 'customer' | 'provider' | 'admin';

export interface AuthUser {
  _id: any;
  name: string;
  email: string;
  role: Role;
  suspended?: boolean;
}

export const getUser = (req: Request): AuthUser => (req as any).user;

export const verifyJwt = async (token: string): Promise<AuthUser | null> => {
  try {
    const decoded = jwt.verify(token, getJwtSecret(), { algorithms: ['HS256'] }) as { id: string; v?: number };
    const user = await User.findById(decoded.id).select('-password');
    if (!user) return null;
    // Tokens issued before a password change / "sign out everywhere" no longer work.
    if ((decoded.v ?? 0) !== (user.tokenVersion ?? 0)) return null;
    return user as unknown as AuthUser;
  } catch {
    return null;
  }
};

export const protect = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ message: 'Not authorized, no token' });
    return;
  }

  const user = await verifyJwt(header.split(' ')[1] as string);
  if (!user) {
    res.status(401).json({ message: 'Not authorized, token failed' });
    return;
  }
  if (user.suspended) {
    res.status(403).json({ code: 'SUSPENDED', message: 'Your account has been suspended. Please contact support.' });
    return;
  }

  (req as any).user = user;
  next();
};

// Usage: router.get('/x', protect, requireRole('admin'), handler)
export const requireRole =
  (...roles: Role[]) =>
  (req: Request, res: Response, next: NextFunction): void => {
    const user = getUser(req);
    if (!user || !roles.includes(user.role)) {
      res.status(403).json({ message: 'Forbidden: insufficient permissions' });
      return;
    }
    next();
  };
