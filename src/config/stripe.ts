import Stripe from 'stripe';

let client: Stripe | null = null;

// Created on first use so the server can start (and tests can run) without
// talking to Stripe. Uses the API version pinned by the installed SDK.
export const getStripe = (): Stripe => {
  if (!client) {
    const key = process.env.STRIPE_SECRET_KEY;
    if (!key) throw new Error('STRIPE_SECRET_KEY is not set. Add it to your .env file.');
    client = new Stripe(key);
  }
  return client;
};

export const getWebhookSecret = (): string => {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) throw new Error('STRIPE_WEBHOOK_SECRET is not set. Add it to your .env file.');
  return secret;
};

// Optional: signing secret of a second webhook endpoint that listens to
// events on connected accounts (needed for account.updated with Connect).
export const getConnectWebhookSecret = (): string | undefined =>
  process.env.STRIPE_CONNECT_WEBHOOK_SECRET || undefined;

// Two-letter country for new provider payout accounts. Must be a country Stripe
// supports for Connect, e.g. US, GB, CA, AU, SG, IN (invite-only), etc.
export const getConnectCountry = (): string => (process.env.STRIPE_CONNECT_COUNTRY || 'US').toUpperCase();

export const getProPriceId = (): string => {
  const id = process.env.STRIPE_PRO_PRICE_ID;
  if (!id) throw new Error('STRIPE_PRO_PRICE_ID is not set. Create a recurring Price in Stripe and add its id.');
  return id;
};

export const CURRENCY = (process.env.CURRENCY || 'usd').toLowerCase();

// Platform commission taken from each booking, in percent (default 10%).
export const getCommissionPercent = (): number => {
  const n = Number(process.env.PLATFORM_COMMISSION_PERCENT ?? 10);
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : 10;
};

export const toCents = (amount: number) => Math.round(amount * 100);
export const fromCents = (cents: number) => Math.round(cents) / 100;
