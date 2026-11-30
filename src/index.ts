import express, { NextFunction, Request, Response } from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import connectDB from './config/db';
import { getAllowedOrigins, getJwtSecret } from './config/env';

dotenv.config();

import authRoutes from './routes/authRoutes';
import bookingRoutes from './routes/bookingRoutes';
import serviceRoutes from './routes/serviceRoutes';
import providerRoutes from './routes/providerRoutes';
import adminRoutes from './routes/adminRoutes';
import reviewRoutes from './routes/reviewRoutes';
import notificationRoutes from './routes/notificationRoutes';
import aiRoutes from './routes/aiRoutes';
import paymentRoutes from './routes/paymentRoutes';
import { stripeWebhook } from './controllers/paymentController';
import { createServer } from 'http';
import { setupSocket } from './socket';

const app = express();
const port = process.env.PORT || 5000;
const httpServer = createServer(app);

app.use(cors({ origin: getAllowedOrigins(), credentials: true }));

// Stripe signs the raw request body, so this route must come before express.json().
app.post('/api/payments/webhook', express.raw({ type: 'application/json' }), stripeWebhook);

app.use(express.json({ limit: '1mb' }));
// Express 5 leaves req.body undefined when a request has no body; default it so
// handlers can safely read optional fields.
app.use((req, _res, next) => {
  if (req.body === undefined) req.body = {};
  next();
});

app.use('/api/auth', authRoutes);
app.use('/api/services', serviceRoutes);
app.use('/api/providers', providerRoutes);
app.use('/api/bookings', bookingRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/reviews', reviewRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/payments', paymentRoutes);

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', message: 'HomeHero API is running' });
});

app.use((req, res) => {
  res.status(404).json({ message: `Route not found: ${req.method} ${req.path}` });
});

// Catches errors such as malformed JSON bodies.
app.use((err: any, req: Request, res: Response, _next: NextFunction) => {
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ message: status >= 500 ? 'Server error' : err.message });
});

if (process.env.NODE_ENV !== 'test') {
  getJwtSecret(); // fail fast if JWT_SECRET is missing
  setupSocket(httpServer);
  connectDB();
  httpServer.listen(port, () => {
    console.log(`Server is running on port ${port}`);
  });
}

export { app, httpServer };
