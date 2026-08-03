import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import connectDB from './config/db';

dotenv.config();

import authRoutes from './routes/authRoutes';
import bookingRoutes from './routes/bookingRoutes';
import aiRoutes from './routes/aiRoutes';
import paymentRoutes from './routes/paymentRoutes';
import { createServer } from 'http';
import { setupSocket } from './socket';

const app = express();
const port = process.env.PORT || 5000;
const httpServer = createServer(app);
setupSocket(httpServer);

// Connect to MongoDB
// Commented out until we have a real URI
// connectDB();

app.use(cors());
app.use(express.json());

app.use('/api/auth', authRoutes);
app.use('/api/bookings', bookingRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/payments', paymentRoutes);

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', message: 'HomeHero API is running' });
});

if (process.env.NODE_ENV !== 'test') {
  httpServer.listen(port, () => {
    console.log(`Server is running on port ${port}`);
  });
}

export { app, httpServer };
