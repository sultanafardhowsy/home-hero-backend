# Home Hero — API

The backend for **Home Hero**, a home-services marketplace for Bangladesh: customers find a provider,
book a time slot, pay after the provider accepts, and confirm the job when it's done. Providers publish
their own services, get paid through Stripe, and grow from a Free plan to Pro or Business.

- **Live API:** https://home-hero-api.vercel.app (health check: `/api/health`)
- **Web app:** https://home-hero-web.vercel.app — source in [home-hero-front](https://github.com/sultanafardhowsy/home-hero-front)
- **Stack:** Node.js · Express 5 · TypeScript · MongoDB (Mongoose 9) · Stripe · Vercel Blob · Google Gemini · socket.io

---

## Contents

1. [Getting started](#getting-started)
2. [Configuration](#configuration)
3. [How the marketplace works](#how-the-marketplace-works)
4. [API reference](#api-reference)
5. [Payments and Stripe setup](#payments-and-stripe-setup)
6. [Security](#security)
7. [Data and migrations](#data-and-migrations)
8. [Testing](#testing)
9. [Deployment (Vercel)](#deployment-vercel)
10. [Project layout](#project-layout)

---

## Getting started

Requirements: Node.js 20+ and a MongoDB database (local or Atlas).

```bash
npm install
cp .env.example .env        # fill in MONGO_URI and JWT_SECRET at least
npm run dev                 # http://localhost:5000
```

On its first database connection the server creates the default categories and plans and runs any
pending one-time data migrations, so an empty database is ready to use.

| Script | What it does |
|---|---|
| `npm run dev` | Development server with auto-reload (nodemon) |
| `npm start` | Run the server once |
| `npm test` | Test suite on an in-memory MongoDB (no setup needed) |
| `npm run typecheck` | TypeScript check |
| `npm run seed` | Create default categories/plans and run migrations on the database in `MONGO_URI` |
| `npm run make-admin -- you@example.com` | Make an existing account an admin (uses `MONGO_URI` from `.env`) |

**The first admin.** Admins can't sign up through the app. Either run `npm run make-admin` against your
database, or put the email in `ADMIN_EMAILS` (useful on Vercel, where the database password stays on the
server): existing accounts in that list are promoted when the server starts.

---

## Configuration

All settings are environment variables (see [`.env.example`](.env.example)).

| Variable | Required | Purpose |
|---|---|---|
| `MONGO_URI` | yes | MongoDB connection string |
| `JWT_SECRET` | yes | Signs login tokens. Use 32+ random characters |
| `JWT_EXPIRES_IN` | | How long a login lasts (default `7d`) |
| `CLIENT_URLS` | | Comma-separated web app URLs allowed by CORS (default `http://localhost:3000`) |
| `CLIENT_URL` | | Web app URL for Stripe redirects (default: first `CLIENT_URLS` entry) |
| `STRIPE_SECRET_KEY` | for payments | `sk_test_…` while testing |
| `STRIPE_WEBHOOK_SECRET` | for payments | Signing secret of the platform webhook endpoint |
| `STRIPE_CONNECT_WEBHOOK_SECRET` | | Signing secret of the connected-accounts webhook (automatic payouts) |
| `STRIPE_PRO_PRICE_ID`, `STRIPE_BUSINESS_PRICE_ID` | for plans | Recurring monthly Stripe Prices; copied into the plan table on startup |
| `STRIPE_CONNECT_COUNTRY` | | Country for provider payout accounts (default `US`) |
| `CURRENCY` | | Charge currency (default `usd`) |
| `PLATFORM_COMMISSION_PERCENT` | | Default commission (10). Admins can change it in Settings |
| `FREE_CANCEL_HOURS`, `LATE_CANCEL_REFUND_PERCENT`, `AUTO_CONFIRM_HOURS` | | Default booking policy (24 / 50 / 72). Admin-editable |
| `APP_UTC_OFFSET_MINUTES` | | Local time for slots (default `360`, Bangladesh) |
| `BLOB_STORE_ID` or `BLOB_READ_WRITE_TOKEN` | for uploads | Vercel Blob store for photos and documents |
| `BLOB_ACCESS` | | `private` (recommended) or `public`. ID documents require `private` |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | for AI | AI chat and cost estimator |
| `ADMIN_EMAILS` | | Existing accounts to promote to admin on startup |
| `PORT` | | Local port (default `5000`) |

Settings marked *admin-editable* are stored in the database once an admin changes them in the dashboard;
the environment value is only the default.

---

## How the marketplace works

### Roles

- **Customer** — searches, books, pays, cancels, confirms jobs, reviews, reports problems, saves services.
- **Provider** — is approved once, publishes services, sets working hours, accepts and completes jobs.
- **Admin** — approves providers, settles disputes, edits categories/plans/settings, pays out, suspends users.

### Providers and services

- A provider signs up, uploads an ID (stored privately) and sends it for review. **Until an admin approves
  them, none of their services are visible or bookable.** Approval happens once; after that admins can
  suspend if needed. Approval also gives the Verified badge.
- Providers publish **services** (listings) in a category: title, description, price per hour or per job,
  area and up to 5 photos. They can save drafts and pause services.
- **Plans** limit how many services can be active: **Free 1, Pro 5, Business unlimited** (editable by
  admins). Every limit check goes through one place (`entitlementService`). When a plan ends, extra
  services are paused, never deleted, and come back on upgrade.

### Booking lifecycle

```
Pending ──accept──▶ Accepted ──customer pays──▶ Paid ──▶ On the Way ──▶ In Progress
   │                   │                         │                          │
 decline/cancel     cancel                    cancel (refund)               ▼
   ▼                   ▼                         ▼               Awaiting Confirmation
Cancelled          Cancelled                 Cancelled            │            │
                                                          customer confirms  customer reports
                                                          (or 72 h pass)     a problem
                                                                  ▼            ▼
                                                              Completed     Disputed ──admin──▶ Completed / Cancelled
```

- Customers book a **one-hour slot** from the provider's working hours. A slot can only be held by one
  active booking (unique `slotKey`); cancelling frees it.
- **Pay after accept:** the customer pays through Stripe Checkout once the provider accepts. `Paid` is set
  only by Stripe (webhook or success-page check), never through the status endpoint.
- **Payment status** (`unpaid / paid / partially_refunded / refunded`) is tracked separately from the job.
- **Refund policy:** a customer cancelling **24 h or more** before the slot gets a full refund, later only
  **50%**. A provider or admin cancelling always refunds in full.
- **Completion:** the provider marks the job done; the customer confirms it (automatically after 72 h).
  Only then is the provider's payout due.
- **Disputes:** instead of confirming (or after a no-show), the customer can report a problem. The
  booking becomes `Disputed`, the provider can respond, and an admin either releases the payment or
  refunds 1–100%.

### Money

- Each payment is split into the platform **commission** (10% by default) and the provider's share. The
  commission is fixed when checkout starts.
- Providers with Stripe Connect are paid automatically; otherwise their share is a pending payout that
  an admin pays (e.g. bank transfer or bKash) and marks as paid.
- Partial refunds reduce the provider's share and the fee proportionally.

### Other features

Reviews with provider replies (public names are shortened, e.g. "Karim H."), notifications (stored and
pushed live), saved services, receipts, provider insights, AI chat and cost estimator, an audit log of
every admin action, and Bangla-friendly data (category names in Bangla, local time).

---

## API reference

All endpoints are under `/api`. Authenticated requests send `Authorization: Bearer <token>`.
Errors are JSON: `{ "message": "...", "code"?: "..." }`.

### Auth — `/api/auth`

| Method | Path | Who | Notes |
|---|---|---|---|
| POST | `/register` | public | `{ name, email, password (8+), role: customer\|provider }` |
| POST | `/login` | public | Locks for 15 min after 8 wrong passwords |
| GET | `/me` | signed in | The current account |
| PATCH | `/password` | signed in | `{ currentPassword, newPassword }` — signs out other devices |
| POST | `/logout-all` | signed in | Ends every session |

### Categories and plans

| Method | Path | Who | Notes |
|---|---|---|---|
| GET | `/categories` | public | Active categories with `listingCount` |
| POST / PATCH | `/categories[/:id]` | admin | Create / edit (name, nameBn, icon, order, active) |
| GET | `/plans` | public | Free / Pro / Business with limits and prices |

### Services (listings) — `/api/listings`

| Method | Path | Who | Notes |
|---|---|---|---|
| GET | `/` | public | Search: `q, category, area, minPrice, maxPrice, verified=1, sort=rating\|price\|-price\|newest, page, limit` |
| GET | `/:id` | public | One service with its provider |
| GET | `/:id/slots?date=YYYY-MM-DD` | public | Free one-hour slots |
| GET | `/:id/reviews` | public | Reviews and average for this service |
| GET | `/sitemap` | public | Ids for the web app's sitemap |
| GET | `/mine` | provider | My services and plan usage |
| POST / PATCH / DELETE | `/[:id]` | provider | Create (publish or draft), edit, delete |
| PATCH | `/:id/status` | provider | `{ status: active\|paused }` (plan limit applies) |
| POST / DELETE | `/:id/images` | provider | Add (`multipart: image`, ≤2 MB) / remove a photo |
| PATCH | `/:id/moderation` | admin | Block or unblock |

### Providers — `/api/providers`

| Method | Path | Who | Notes |
|---|---|---|---|
| GET | `/:id` | public | Public profile, services, completed-job count |
| GET | `/:id/reviews` | public | |
| GET / PATCH | `/me` | provider | Profile, working hours, availability, plan usage, approval |
| GET | `/me/approval` | provider | Approval status and documents |
| POST / DELETE | `/me/documents[/:docId]` | provider | Upload (`multipart: file, kind`, JPG/PNG/WebP/PDF ≤5 MB) / remove |
| POST | `/me/submit` | provider | Send for approval (needs a national ID) |
| GET | `/:id/documents/:docId` | the provider, admin | View a private document |
| GET | `/me/insights?months=6` | provider | Earnings, jobs, acceptance, top services by month |

### Bookings — `/api/bookings`

| Method | Path | Who | Notes |
|---|---|---|---|
| POST | `/` | customer | `{ listingId, date, time, address, notes? }` — price comes from the service |
| GET | `/` | signed in | Customer: mine · provider: my jobs · admin: all |
| GET | `/policy` | public | Current cancellation and confirmation rules |
| GET | `/:id` | participants, admin | |
| PATCH | `/:id/status` | participants, admin | `{ status, reason? }` (see lifecycle) |
| GET | `/:id/cancellation` | participants | What cancelling now would refund |
| GET | `/:id/receipt` | participants, admin | For paid bookings; the fee split only for provider/admin |
| POST | `/:id/review` | customer | `{ rating 1–5, comment? }`, once, after completion |
| POST / GET | `/:id/dispute` | customer / participants | Report a problem · view it |
| PATCH | `/:id/dispute/response` | provider | Respond to a report |

### Payments — `/api/payments`

| Method | Path | Who | Notes |
|---|---|---|---|
| POST | `/checkout-booking` | customer | `{ bookingId }` → Stripe Checkout URL (booking must be `Accepted`) |
| POST | `/create-checkout-session` | provider | `{ plan: pro\|business }` → subscription checkout |
| POST | `/billing-portal` | provider | Change or cancel a plan in Stripe |
| POST | `/verify-session` | signed in | `{ sessionId }` from the success page |
| GET | `/me` | signed in | Payments (customer) or earnings (provider) |
| POST / GET | `/connect/onboard`, `/connect/status`, `/connect/dashboard` | provider | Stripe Connect payouts |
| POST | `/webhook` | Stripe | Signed events only |

### Other

| Method | Path | Who | Notes |
|---|---|---|---|
| GET / POST / DELETE | `/favorites`, `/favorites/ids`, `/favorites/:listingId` | customer | Saved services |
| GET / PATCH | `/notifications`, `/notifications/:id/read`, `/notifications/read-all` | signed in | |
| PATCH | `/reviews/:id/reply` | provider | Public reply |
| PATCH | `/reviews/:id/visibility` | admin | Hide abusive reviews |
| POST | `/ai/chat`, `/ai/estimate` | public | Rate limited |
| GET | `/images/*` | public | Service photos from a private Blob store |
| GET | `/services`, `/services/:id/providers` | public | Legacy endpoints for older clients |

### Admin — `/api/admin` (admin only)

| Method | Path | Notes |
|---|---|---|
| GET | `/stats` | Revenue (commission + subscriptions), users, bookings |
| GET / PATCH | `/users`, `/users/:id` | List (`role, q`), suspend / restore (ends sessions) |
| PATCH | `/providers/:id` | `{ verified }` — only for approved providers |
| GET / PATCH | `/approvals?status=`, `/providers/:id/approval` | Review queue · `{ decision: approve\|reject, note }` |
| GET / PATCH | `/disputes?status=`, `/disputes/:id/resolve` | `{ outcome: release\|refund, refundPercent, note }` |
| GET | `/bookings?status=&page=` | |
| GET / PATCH | `/payouts`, `/payments/:id/payout` | Manual payouts that are due · mark as paid |
| GET | `/categories` | Including hidden ones |
| GET / PATCH | `/plans`, `/plans/:key` | Limits apply to everyone on the plan immediately |
| GET / PATCH | `/settings` | Commission and booking policy |
| GET | `/audit?action=&page=` | Read-only log of admin actions |

### Real time (socket.io)

Not available on Vercel (serverless); runs when the server is started as a long-running process.
Connect with `io(API_URL, { auth: { token } })`. Each user receives their `notification` events; a
booking's customer and provider can join its room for chat, location and `booking_status` updates.

---

## Payments and Stripe setup

Use **test mode** until you're ready to take real money; the same steps apply in live mode.

1. **Products and prices.** Create recurring monthly prices for Pro and Business and set
   `STRIPE_PRO_PRICE_ID` / `STRIPE_BUSINESS_PRICE_ID`. The plan table picks them up on startup, and admins
   can change them later in Catalog. The prices shown in the app must match the Stripe prices.
2. **Customer portal.** Turn it on in Stripe (Settings → Billing → Customer portal) so providers can
   change or cancel plans.
3. **Webhooks (required).** Without them, payments only register when the customer returns to the site.
   - Platform endpoint → `https://<api>/api/payments/webhook` with `checkout.session.completed`,
     `checkout.session.async_payment_succeeded`, `customer.subscription.created`,
     `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`.
     Put its signing secret in `STRIPE_WEBHOOK_SECRET`.
   - Connected-accounts endpoint (only for automatic payouts) → same URL, "events on connected accounts",
     `account.updated`. Secret in `STRIPE_CONNECT_WEBHOOK_SECRET`.
   - Locally: `stripe listen --forward-to localhost:5000/api/payments/webhook` (add
     `--forward-connect-to …` for Connect).
4. **Automatic payouts (optional).** Enable Connect with Express accounts and set
   `STRIPE_CONNECT_COUNTRY`. Stripe must support both your platform's and your providers' countries.
   Without Connect, admins pay providers manually from the Payouts list.

The live deployment currently uses Stripe **test mode** with both webhooks configured. When switching to
live keys, create the webhooks again in live mode and update the secrets.

---

## Security

- **Sessions:** JWT (HS256 only), 7-day lifetime. Every token carries a version, so changing the password,
  "sign out everywhere" and suspension end all sessions at once.
- **Passwords:** 8–72 characters, bcrypt cost 12. Logins for unknown emails take as long as wrong
  passwords.
- **Rate limits** shared across serverless instances (stored in MongoDB): sign-ups, logins (plus an
  8-attempt lockout per email), password changes, bookings, reviews, disputes, uploads and AI.
- **Input:** request bodies containing MongoDB operators (`$…`, dotted keys) are rejected; query strings
  are parsed flat; uploads are checked by their real file type and size.
- **Headers:** helmet (HSTS, nosniff, frame blocking, strict CSP for this JSON API); no `x-powered-by`.
- **Privacy:** public endpoints never expose emails, Stripe ids or documents; ID documents are stored
  privately and every admin view is audited; 500 errors don't reveal internals.
- **Payments:** prices always come from the server; Stripe webhooks are signature-checked; amounts that
  don't match a booking are refunded automatically.

---

## Data and migrations

Collections: `users`, `providers`, `categories`, `listings`, `subscriptionplans`, `bookings`, `payments`,
`subscriptions`, `reviews`, `disputes`, `favorites`, `notifications`, `messages`, `settings`, `auditlogs`,
`ratelimits`, `migrations`.

On startup `src/data/setup.ts` seeds categories and plans, then runs one-time migrations (recorded in
`migrations`, so each runs once):

| Migration | What it did |
|---|---|
| `phaseA-listings` | Turned old provider skills into services; gave old bookings a snapshot |
| `phaseB-booking-payments` | Added payment status; made open bookings hold their time slot |
| `phaseC-review-listings` | Linked reviews to the reviewed service |
| `phaseD-provider-approvals` | Approved everyone who was already a provider |

Bookings store a **snapshot** of the service title and price, so history stays correct when a service
changes or is deleted.

---

## Testing

```bash
npm test
```

Jest + supertest against an in-memory MongoDB (downloaded on first run). Stripe and Blob calls are mocked;
no keys are needed. About 120 tests cover auth, bookings, slots, refunds, payments and webhooks,
plans, approvals, disputes, admin tools, security and search.

Notes:
- Rate limits are off in tests unless a test sets `FORCE_RATE_LIMITS=1`.
- The in-memory database writes to the system temp folder. If that disk is full the database crashes;
  point it elsewhere with `TEMP`/`TMP` (Windows) or `TMPDIR`.

---

## Deployment (Vercel)

The API runs as a Vercel serverless function: `api/index.ts` exports the Express app and `vercel.json`
routes every path to it.

```bash
npx vercel deploy --prod
```

Set the environment variables in the Vercel project (Settings → Environment Variables). Connect a Blob
store to the project for uploads (it sets `BLOB_STORE_ID`; use `BLOB_ACCESS=private`). The database
connection, settings and migrations are handled on each cold start. Live chat (socket.io) needs a
long-running server and is disabled on Vercel.

---

## Project layout

```
api/index.ts              Vercel entry point
src/
  index.ts                Express app: middleware, routes, error handling
  config/                 env, database, Stripe
  middleware/             auth (JWT, roles), security (operator-key check, safe errors)
  models/                 Mongoose schemas
  controllers/            request handlers per area
  routes/                 URL → handler wiring, rate limits, uploads
  services/               business rules: entitlements, schedule & refund policy, payments,
                          settings, rate limits, images/documents, audit, notifications, visibility
  data/                   default categories/plans, startup setup and migrations
  scripts/makeAdmin.ts    promote an account to admin
  socket.ts               real-time chat and notifications
tests/                    Jest suites (one per feature area)
```
