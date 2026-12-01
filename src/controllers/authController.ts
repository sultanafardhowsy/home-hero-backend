import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import User from '../models/User';
import Provider from '../models/Provider';
import { getJwtSecret, getJwtExpiry } from '../config/env';
import { getUser } from '../middleware/authMiddleware';
import { serverError } from '../middleware/security';
import { clear, hit, peek, rateLimitsEnabled } from '../services/rateLimitService';

// Only these roles can be chosen at signup. Admins are promoted manually.
const SELF_ASSIGNABLE_ROLES = ['customer', 'provider'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BCRYPT_ROUNDS = 12;

// Failed logins per email before the account is locked for a while.
const MAX_FAILED_LOGINS = 8;
const LOCKOUT_MS = 15 * 60_000;

/** New passwords: 8–72 bytes (bcrypt ignores anything after 72 bytes). */
export const passwordProblem = (password: unknown): string | null => {
  const p = String(password ?? '');
  if (p.length < 8) return 'Password must be at least 8 characters';
  if (Buffer.byteLength(p, 'utf8') > 72) return 'Password is too long';
  return null;
};

// Compared against when the email doesn't exist, so an unknown email takes as
// long as a wrong password (no hint about which emails have accounts).
let dummyHash: Promise<string> | null = null;
const getDummyHash = () => (dummyHash ??= bcrypt.hash('no-such-user-password', BCRYPT_ROUNDS));

/** The token carries the user's tokenVersion; bumping it signs out every device. */
const generateToken = (user: { id?: string; _id?: unknown; tokenVersion?: number | null }) =>
  jwt.sign({ id: String(user.id ?? user._id), v: user.tokenVersion ?? 0 }, getJwtSecret(), {
    algorithm: 'HS256',
    expiresIn: getJwtExpiry() as any,
  });

const toAuthResponse = (user: any) => ({
  _id: user.id,
  name: user.name,
  email: user.email,
  role: user.role,
  token: generateToken(user),
});

export const registerUser = async (req: Request, res: Response): Promise<void> => {
  const { name, password } = req.body;
  const email = String(req.body.email || '').trim().toLowerCase();
  const role = req.body.role || 'customer';

  if (!name || !String(name).trim()) {
    res.status(400).json({ message: 'Name is required' });
    return;
  }
  if (!EMAIL_RE.test(email) || email.length > 254) {
    res.status(400).json({ message: 'A valid email is required' });
    return;
  }
  const problem = passwordProblem(password);
  if (problem) {
    res.status(400).json({ message: problem });
    return;
  }
  if (!SELF_ASSIGNABLE_ROLES.includes(role)) {
    res.status(400).json({ message: 'Role must be customer or provider' });
    return;
  }

  try {
    if (await User.findOne({ email })) {
      res.status(400).json({ message: 'User already exists' });
      return;
    }

    const hashedPassword = await bcrypt.hash(String(password), BCRYPT_ROUNDS);
    const user = await User.create({ name: String(name).trim().slice(0, 100), email, password: hashedPassword, role });

    // Every provider starts on the free plan with an empty profile.
    if (user.role === 'provider') {
      await Provider.create({
        user: user._id,
        businessName: `${user.name}'s Services`,
      });
    }

    res.status(201).json(toAuthResponse(user));
  } catch (error) {
    serverError(res, error, 'register');
  }
};

export const loginUser = async (req: Request, res: Response): Promise<void> => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password ?? '');
  const lockKey = `login-fail:${email}`;

  try {
    // Too many wrong passwords for this email: wait before trying again.
    if (rateLimitsEnabled() && (await peek(lockKey)) >= MAX_FAILED_LOGINS) {
      res.setHeader('Retry-After', String(LOCKOUT_MS / 1000));
      res.status(429).json({ code: 'LOCKED', message: 'Too many failed attempts. Please wait 15 minutes and try again.' });
      return;
    }

    const user = await User.findOne({ email });
    const ok = await bcrypt.compare(password, user?.password || (await getDummyHash()));
    if (!user || !ok) {
      if (rateLimitsEnabled()) await hit(lockKey, LOCKOUT_MS);
      res.status(401).json({ message: 'Invalid email or password' });
      return;
    }
    if (user.suspended) {
      res.status(403).json({ code: 'SUSPENDED', message: 'Your account has been suspended. Please contact support.' });
      return;
    }
    await clear(lockKey);
    res.json(toAuthResponse(user));
  } catch (error) {
    serverError(res, error, 'login');
  }
};

// GET /api/auth/me — lets the frontend refresh the logged-in user
export const getMe = async (req: Request, res: Response): Promise<void> => {
  const user: any = getUser(req);
  const { password: _pw, tokenVersion: _v, ...safe } = typeof user.toObject === 'function' ? user.toObject() : user;
  res.json(safe);
};

// PATCH /api/auth/password  { currentPassword, newPassword } — signs out other devices
export const changePassword = async (req: Request, res: Response): Promise<void> => {
  const user = await User.findById(getUser(req)._id);
  if (!user) {
    res.status(401).json({ message: 'Not authorized' });
    return;
  }
  if (!(await bcrypt.compare(String(req.body.currentPassword ?? ''), user.password))) {
    res.status(400).json({ code: 'WRONG_PASSWORD', message: 'Your current password is not correct' });
    return;
  }
  const problem = passwordProblem(req.body.newPassword);
  if (problem) {
    res.status(400).json({ message: problem });
    return;
  }
  user.password = await bcrypt.hash(String(req.body.newPassword), BCRYPT_ROUNDS);
  user.tokenVersion = (user.tokenVersion ?? 0) + 1;
  user.passwordChangedAt = new Date();
  await user.save();
  // A fresh token for this device; every other session is now signed out.
  res.json(toAuthResponse(user));
};

// POST /api/auth/logout-all — signs out every device, including this one
export const logoutAll = async (req: Request, res: Response): Promise<void> => {
  await User.updateOne({ _id: getUser(req)._id }, { $inc: { tokenVersion: 1 } });
  res.json({ message: 'Signed out everywhere' });
};
