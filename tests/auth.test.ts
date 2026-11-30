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

  it('should not allow signing up as admin', async () => {
    const res = await request(app).post('/api/auth/register').send({
      name: 'Sneaky',
      email: 'sneaky@example.com',
      password: 'password123',
      role: 'admin',
    });
    expect(res.statusCode).toEqual(400);
  });

  it('should reject short passwords and invalid emails', async () => {
    const shortPw = await request(app)
      .post('/api/auth/register')
      .send({ name: 'A', email: 'a@example.com', password: '123' });
    expect(shortPw.statusCode).toEqual(400);

    const badEmail = await request(app)
      .post('/api/auth/register')
      .send({ name: 'A', email: 'not-an-email', password: 'password123' });
    expect(badEmail.statusCode).toEqual(400);
  });

  it('should return the current user without the password', async () => {
    const reg = await request(app).post('/api/auth/register').send({
      name: 'Me',
      email: 'me@example.com',
      password: 'password123',
    });
    const res = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${reg.body.token}`);
    expect(res.statusCode).toEqual(200);
    expect(res.body.email).toEqual('me@example.com');
    expect(res.body.password).toBeUndefined();
  });
});
