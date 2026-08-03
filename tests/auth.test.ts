import request from 'supertest';
import { app } from '../src/index';

describe('Auth Endpoints', () => {
  it('should register a new customer', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({
        name: 'Test Customer',
        email: 'testcustomer1@example.com',
        password: 'password123',
        role: 'customer'
      });

    expect(res.statusCode).toEqual(201);
    expect(res.body).toHaveProperty('token');
    expect(res.body.email).toEqual('testcustomer1@example.com');
  });

  it('should not register a user with an existing email', async () => {
    // First, register a user
    await request(app).post('/api/auth/register').send({
      name: 'Existing Customer',
      email: 'testcustomer2@example.com',
      password: 'password123',
      role: 'customer'
    });

    // Try to register again with same email
    const res = await request(app)
      .post('/api/auth/register')
      .send({
        name: 'Another Customer',
        email: 'testcustomer2@example.com',
        password: 'password123',
        role: 'customer'
      });

    expect(res.statusCode).toEqual(400);
    expect(res.body.message).toEqual('User already exists');
  });

  it('should login an existing user', async () => {
    // First, register a user
    await request(app).post('/api/auth/register').send({
      name: 'Login Customer',
      email: 'testcustomer3@example.com',
      password: 'password123',
      role: 'customer'
    });

    // Then login
    const res = await request(app)
      .post('/api/auth/login')
      .send({
        email: 'testcustomer3@example.com',
        password: 'password123'
      });

    expect(res.statusCode).toEqual(200);
    expect(res.body).toHaveProperty('token');
  });

  it('should fail login with incorrect password', async () => {
    // First, register a user
    await request(app).post('/api/auth/register').send({
      name: 'Login Customer',
      email: 'testcustomer4@example.com',
      password: 'password123',
      role: 'customer'
    });

    // Then login with wrong password
    const res = await request(app)
      .post('/api/auth/login')
      .send({
        email: 'testcustomer4@example.com',
        password: 'wrongpassword'
      });

    expect(res.statusCode).toEqual(401);
    expect(res.body.message).toEqual('Invalid email or password');
  });
});
