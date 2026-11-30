import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import User from '../models/User';
import Provider from '../models/Provider';
import { getJwtSecret } from '../config/env';

// Only these roles can be chosen at signup. Admins are promoted manually.
const SELF_ASSIGNABLE_ROLES = ['customer', 'provider'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const generateToken = (id: string) => jwt.sign({ id }, getJwtSecret(), { expiresIn: '30d' });

const toAuthResponse = (user: any) => ({
  _id: user.id,
  name: user.name,
  email: user.email,
  role: user.role,
  token: generateToken(user.id),
});

export const registerUser = async (req: Request, res: Response): Promise<void> => {
  const { name, password } = req.body;
  const email = String(req.body.email || '').trim().toLowerCase();
  const role = req.body.role || 'customer';

  if (!name || !String(name).trim()) {
    res.status(400).json({ message: 'Name is required' });
    return;
  }
  if (!EMAIL_RE.test(email)) {
    res.status(400).json({ message: 'A valid email is required' });
    return;
  }
  if (!password || String(password).length < 6) {
    res.status(400).json({ message: 'Password must be at least 6 characters' });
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

    const hashedPassword = await bcrypt.hash(String(password), 10);
    const user = await User.create({ name: String(name).trim(), email, password: hashedPassword, role });

    // Every provider starts on the free plan with an empty profile.
    if (user.role === 'provider') {
      await Provider.create({
        user: user._id,
        businessName: `${user.name}'s Services`,
        skills: [],
      });
    }

    res.status(201).json(toAuthResponse(user));
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
};

export const loginUser = async (req: Request, res: Response): Promise<void> => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const { password } = req.body;

  try {
    const user = await User.findOne({ email });
    if (user && password && (await bcrypt.compare(String(password), user.password))) {
      if (user.suspended) {
        res.status(403).json({ code: 'SUSPENDED', message: 'Your account has been suspended. Please contact support.' });
        return;
      }
      res.json(toAuthResponse(user));
    } else {
      res.status(401).json({ message: 'Invalid email or password' });
    }
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
};

// GET /api/auth/me — lets the frontend refresh the logged-in user
export const getMe = async (req: Request, res: Response): Promise<void> => {
  res.json((req as any).user);
};
