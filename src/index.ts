import express, { NextFunction, Request, Response } from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import connectDB from './config/db';
import { getAllowedOrigins, getJwtSecret } from './config/env';

dotenv.config();

import authRoutes from './routes/authRoutes';
import bookingRoutes from './routes/bookingRoutes';
import serviceRoutes from './routes/serviceRoutes';
import { categoryRouter, planRouter } from './routes/categoryRoutes';
import listingRoutes from './routes/listingRoutes';
import providerRoutes from './routes/providerRoutes';
import adminRoutes from './routes/adminRoutes';
import reviewRoutes from './routes/reviewRoutes';
import notificationRoutes from './routes/notificationRoutes';
import aiRoutes from './routes/aiRoutes';
import paymentRoutes from './routes/paymentRoutes';
import favoriteRoutes from './routes/favoriteRoutes';
import { stripeWebhook } from './controllers/paymentController';
import { serveImage } from './services/imageService';
import { refreshSettings } from './services/settingsService';
import helmet from 'helmet';
import { rejectOperatorKeys } from './middleware/security';
import { createServer } from 'http';
import { setupSocket } from './socket';

const app = express();
app.disable('x-powered-by');
// Query strings are parsed flat (?a=1&b=2), never into objects like ?status[$ne]=x.
app.set('query parser', 'simple');
// Behind Vercel's proxy: req.ip is the client's address.
app.set('trust proxy', 1);
const port = process.env.PORT || 5000;
const httpServer = createServer(app);

// Security headers. Images are fetched by the web app on another domain, so they
// may be loaded cross-origin; this API serves JSON and images only, so a strict
// content policy costs nothing.
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"], imgSrc: ["'self'", 'data:'] } },
  })
);
app.use(cors({ origin: getAllowedOrigins(), credentials: true }));

// Health check works even when the database is down.
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', message: 'HomeHero API is running' });
});

// Make sure MongoDB is connected before handling a request. Locally this connects
// once at startup; on Vercel it reconnects when a fresh function instance starts.
// Tests connect to their own in-memory database instead.
if (process.env.NODE_ENV !== 'test') {
  app.use(async (_req, res, next) => {
    try {
      await connectDB();
      next();
    } catch (err: any) {
      console.error('Database connection failed:', err.message);
      res.status(503).json({ message: 'Database unavailable, please try again shortly' });
    }
  });
}

// Admin-editable settings (commission, refund rules) are re-read at most once a minute.
app.use(async (_req, _res, next) => {
  try {
    await refreshSettings();
  } catch (err: any) {
    console.error('Settings refresh failed:', err?.message || err);
  }
  next();
});

// Stripe signs the raw request body, so this route must come before express.json().
app.post('/api/payments/webhook', express.raw({ type: 'application/json' }), stripeWebhook);

app.use(express.json({ limit: '1mb' }));
app.use(rejectOperatorKeys);
// Express 5 leaves req.body undefined when a request has no body; default it so
// handlers can safely read optional fields.
app.use((req, _res, next) => {
  if (req.body === undefined) req.body = {};
  next();
});

// Service photos from a private Blob store (see imageService).
app.get('/api/images/*path', (req, res, next) => {
  const parts = (req.params as { path?: string[] }).path || [];
  serveImage(parts.join('/'), res).catch(next);
});
app.use('/api/auth', authRoutes);
app.use('/api/services', serviceRoutes); // legacy, pre-Phase-A frontend
app.use('/api/categories', categoryRouter);
app.use('/api/plans', planRouter);
app.use('/api/listings', listingRoutes);
app.use('/api/providers', providerRoutes);
app.use('/api/bookings', bookingRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/reviews', reviewRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/favorites', favoriteRoutes);

app.use((req, res) => {
  res.status(404).json({ message: `Route not found: ${req.method} ${req.path}` });
});

// Catches errors such as malformed JSON bodies.
app.use((err: any, req: Request, res: Response, _next: NextFunction) => {
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ message: status >= 500 ? 'Server error' : err.message });
});

// A long-running server (with socket.io for chat and live notifications) runs
// everywhere except tests and Vercel, where api/index.ts exports the app as a
// serverless function instead. Vercel sets process.env.VERCEL automatically.
if (process.env.NODE_ENV !== 'test' && !process.env.VERCEL) {
  getJwtSecret(); // fail fast if JWT_SECRET is missing
  setupSocket(httpServer);
  connectDB().catch((err) => console.error('MongoDB connection failed:', err.message));
  httpServer.listen(port, () => {
    console.log(`Server is running on port ${port}`);
  });
}

export { app, httpServer };
// Vercel's Express support looks for a default export.
export default app;
