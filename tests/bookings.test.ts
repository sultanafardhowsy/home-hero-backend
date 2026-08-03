import request from 'supertest';
import { app } from '../src/index';

describe('Booking Endpoints', () => {
  let token: string;
  let serviceId: string;
  let bookingId: string;

  beforeAll(async () => {
    // 1. Register a provider
    const providerRes = await request(app).post('/api/auth/register').send({
      name: 'Test Provider',
      email: 'provider@example.com',
      password: 'password123',
      role: 'provider'
    });

    // 2. Register a customer and get token
    const customerRes = await request(app).post('/api/auth/register').send({
      name: 'Test Customer',
      email: 'customer@example.com',
      password: 'password123',
      role: 'customer'
    });
    token = customerRes.body.token;
  });

  it('should fail to create booking without auth token', async () => {
    const res = await request(app)
      .post('/api/bookings')
      .send({
        serviceId: 'dummy_id',
        date: new Date().toISOString(),
        time: '10:00 AM'
      });

    expect(res.statusCode).toEqual(401);
  });
});
