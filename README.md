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
