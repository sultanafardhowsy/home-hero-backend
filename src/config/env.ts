// Central place for configuration that must be valid before the server starts.

let warnedWeakSecret = false;
export const getJwtSecret = (): string => {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET is not set. Add it to your .env file.');
  }
  if (secret.length < 32 && process.env.NODE_ENV !== 'test' && !warnedWeakSecret) {
    warnedWeakSecret = true;
    console.warn('JWT_SECRET is shorter than 32 characters. Use a long random value.');
  }
  return secret;
};

/** How long a login lasts, e.g. "7d" (JWT_EXPIRES_IN). */
export const getJwtExpiry = (): string => process.env.JWT_EXPIRES_IN || '7d';

// Comma-separated list, e.g. CLIENT_URLS=http://localhost:3000,https://homehero.app
export const getAllowedOrigins = (): string[] => {
  const raw = process.env.CLIENT_URLS || process.env.CLIENT_URL || 'http://localhost:3000';
  return raw
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
};

// Base URL of the web app, used for Stripe success / cancel redirects.
export const getClientUrl = (): string =>
  (process.env.CLIENT_URL || getAllowedOrigins()[0] || 'http://localhost:3000').replace(/\/$/, '');

