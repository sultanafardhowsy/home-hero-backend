// Central place for configuration that must be valid before the server starts.

export const getJwtSecret = (): string => {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET is not set. Add it to your .env file.');
  }
  return secret;
};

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

// Number of services a provider on the free plan may offer.
export const FREE_PLAN_SERVICE_LIMIT = 1;
