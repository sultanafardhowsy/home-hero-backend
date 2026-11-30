# home-hero-backend

## Setup

```bash
npm install
cp .env.example .env   # then fill in MONGO_URI and JWT_SECRET (required)
npm run seed           # adds the home-service catalog
npm run dev
npm test               # runs against an in-memory MongoDB
```

## API (phase 1)

| Method | Path | Who | Notes |
|---|---|---|---|
| POST | `/api/auth/register` | public | role: `customer` or `provider` only |
| POST | `/api/auth/login` | public | |
| GET | `/api/auth/me` | logged in | |
| GET | `/api/services` | public | `?category=` |
| GET | `/api/services/:id/providers` | public | available providers for a service, Pro first |
| POST / PATCH | `/api/services[/:id]` | admin | manage the catalog |
| GET | `/api/providers` | public | `?skill=&area=&q=&minPrice=&maxPrice=` |
| GET | `/api/providers/:id` | public | |
| GET / PATCH | `/api/providers/me` | provider | free plan: 1 service, else `403 UPGRADE_REQUIRED` |
| POST | `/api/bookings` | customer | price is taken from the provider profile |
| GET | `/api/bookings` | logged in | customer: own, provider: jobs, admin: all |
| GET | `/api/bookings/:id` | participants, admin | |
| PATCH | `/api/bookings/:id/status` | participants, admin | `{ status, reason? }` |
| GET | `/api/admin/stats`, `/api/admin/users` | admin | |

### Booking statuses

`Pending → Accepted → Paid → (On the Way) → (In Progress) → Completed`

- Provider: accept or decline (`Cancelled`) a pending request; move a paid job forward.
- Customer: cancel while `Pending` or `Accepted`.
- `Paid` is set only by the Stripe webhook (phase 2), never through this endpoint.

### Socket.io

Connect with `io(API_URL, { auth: { token } })`. Only a booking's customer and provider can join its room. Status changes are pushed as `booking_status`.

## Payments (phase 2)

| Method | Path | Who | Notes |
|---|---|---|---|
| POST | `/api/payments/checkout-booking` | customer | `{ bookingId }` → Stripe Checkout URL. Booking must be `Accepted`. |
| POST | `/api/payments/create-checkout-session` | provider | Pro plan subscription → Stripe Checkout URL. Price comes from `STRIPE_PRO_PRICE_ID`. |
| POST | `/api/payments/billing-portal` | provider | Stripe portal to update card or cancel Pro |
| POST | `/api/payments/verify-session` | logged in | `{ sessionId }` from the success URL; re-checks with Stripe |
| GET | `/api/payments/me` | logged in | customer: payments, provider: earnings |
| POST | `/api/payments/webhook` | Stripe | signed events only |

**How money flows**

1. Customer requests a job → provider accepts → customer pays through Stripe Checkout.
2. Stripe confirms with `checkout.session.completed` → booking becomes `Paid`, and the payment is split into
   `platformFee` (`PLATFORM_COMMISSION_PERCENT`, default 10%) and `providerEarnings`.
3. If the booking was cancelled while the customer was paying, or the amount doesn't match, the payment is refunded automatically.
4. An admin cancelling a paid booking refunds it in full.

Payouts to providers are not automatic yet: providers' earnings are recorded, and the admin pays them out.
Stripe Connect (automatic payouts) is planned for phase 4.

**Pro plan**

- Free providers can offer 1 service. Subscribing to Pro unlocks unlimited services.
- `customer.subscription.*` webhooks keep the plan in sync. `past_due` keeps Pro on while Stripe retries the card.
- When Pro ends, extra services are hidden (kept in `inactiveSkills`) and come back if the provider re-subscribes.

**Stripe setup**

1. In the Stripe dashboard (test mode), create a product "Home Hero Pro" with a recurring monthly price. Put its `price_...` id in `STRIPE_PRO_PRICE_ID`.
2. Turn on the customer portal (Settings > Billing > Customer portal).
3. Local webhooks: install the Stripe CLI and run
   `stripe listen --forward-to localhost:5000/api/payments/webhook`, then copy the `whsec_...` it prints into `STRIPE_WEBHOOK_SECRET`.
4. Production: add a webhook endpoint `https://<your-api>/api/payments/webhook` with the events
   `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `customer.subscription.created`,
   `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`.
