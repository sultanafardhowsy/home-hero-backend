import request from 'supertest';
import jwt from 'jsonwebtoken';
import { app } from '../src/index';
import User from '../src/models/User';
import { register, auth, makeAdmin } from './helpers';

const login = (email: string, password: string, ip = '198.51.100.1') =>
  request(app).post('/api/auth/login').set('X-Real-IP', ip).send({ email, password });

afterEach(() => {
  delete process.env.FORCE_RATE_LIMITS;
});

describe('Passwords and sessions', () => {
  it('requires 8+ character passwords for new accounts', async () => {
    const res = await request(app).post('/api/auth/register').send({ name: 'A', email: 'short@example.com', password: 'abc1234' });
    expect(res.statusCode).toBe(400);
    expect(res.body.message).toMatch(/at least 8/);
    const long = await request(app).post('/api/auth/register').send({ name: 'A', email: 'long@example.com', password: 'x'.repeat(73) });
    expect(long.body.message).toMatch(/too long/);
  });

  it('changing the password signs out other devices and needs the current password', async () => {
    const user = await register('customer');
    const email = (await User.findById(user.id))!.email;
    const other = (await login(email, 'password123')).body.token as string;

    const wrong = await request(app).patch('/api/auth/password').set(auth(user.token)).send({ currentPassword: 'nope', newPassword: 'brand-new-pass' });
    expect(wrong.body.code).toBe('WRONG_PASSWORD');
    const weak = await request(app).patch('/api/auth/password').set(auth(user.token)).send({ currentPassword: 'password123', newPassword: 'short' });
    expect(weak.statusCode).toBe(400);

    const ok = await request(app).patch('/api/auth/password').set(auth(user.token)).send({ currentPassword: 'password123', newPassword: 'brand-new-pass' });
    expect(ok.statusCode).toBe(200);
    expect((await request(app).get('/api/auth/me').set(auth(other))).statusCode).toBe(401);
    expect((await request(app).get('/api/auth/me').set(auth(user.token))).statusCode).toBe(401);
    expect((await request(app).get('/api/auth/me').set(auth(ok.body.token))).statusCode).toBe(200);
    expect((await login(email, 'password123')).statusCode).toBe(401);
    expect((await login(email, 'brand-new-pass')).statusCode).toBe(200);
  });

  it('"sign out everywhere" invalidates every token', async () => {
    const user = await register('customer');
    expect((await request(app).post('/api/auth/logout-all').set(auth(user.token))).statusCode).toBe(200);
    expect((await request(app).get('/api/auth/me').set(auth(user.token))).statusCode).toBe(401);
  });

  it('rejects tokens signed with another algorithm or secret, and never returns secrets', async () => {
    const user = await register('customer');
    const none = jwt.sign({ id: user.id, v: 0 }, '', { algorithm: 'none' } as any);
    const forged = jwt.sign({ id: user.id, v: 0 }, 'not-the-secret');
    expect((await request(app).get('/api/auth/me').set(auth(none))).statusCode).toBe(401);
    expect((await request(app).get('/api/auth/me').set(auth(forged))).statusCode).toBe(401);
    const me = await request(app).get('/api/auth/me').set(auth(user.token));
    expect(me.body.password).toBeUndefined();
    expect(me.body.tokenVersion).toBeUndefined();
    // Tokens expire (7 days by default).
    const { exp, iat } = jwt.decode(user.token) as { exp: number; iat: number };
    expect(exp - iat).toBe(7 * 24 * 3600);
  });
});

describe('Brute force and abuse limits', () => {
  it('locks an email after repeated wrong passwords, even from different addresses', async () => {
    process.env.FORCE_RATE_LIMITS = '1';
    await register('customer');
    const email = (await User.findOne({ role: 'customer' }))!.email;
    for (let i = 0; i < 8; i++) expect((await login(email, 'wrong-password', `198.51.100.${i + 10}`)).statusCode).toBe(401);
    const locked = await login(email, 'password123', '198.51.100.99');
    expect(locked.statusCode).toBe(429);
    expect(locked.body.code).toBe('LOCKED');
    // Another account is unaffected.
    const other = await register('customer');
    const otherEmail = (await User.findById(other.id))!.email;
    expect((await login(otherEmail, 'password123', '198.51.100.99')).statusCode).toBe(200);
  });

  it('a successful login clears earlier failures', async () => {
    process.env.FORCE_RATE_LIMITS = '1';
    const user = await register('customer');
    const email = (await User.findById(user.id))!.email;
    for (let i = 0; i < 5; i++) await login(email, 'wrong-password');
    expect((await login(email, 'password123')).statusCode).toBe(200);
    for (let i = 0; i < 5; i++) expect((await login(email, 'wrong-password')).statusCode).toBe(401);
  });

  it('limits sign-ups per address', async () => {
    process.env.FORCE_RATE_LIMITS = '1';
    const signup = (n: number) =>
      request(app).post('/api/auth/register').set('X-Real-IP', '203.0.113.5').send({ name: 'Bot', email: `bot${n}@example.com`, password: 'password123' });
    for (let i = 0; i < 10; i++) expect((await signup(i)).statusCode).toBe(201);
    const blocked = await signup(99);
    expect(blocked.statusCode).toBe(429);
    expect(blocked.headers['retry-after']).toBeTruthy();
  });
});

describe('Injection and information leaks', () => {
  it('rejects MongoDB operators in request bodies', async () => {
    await register('customer');
    const res = await request(app).post('/api/auth/login').send({ email: { $ne: null }, password: { $ne: null } });
    expect(res.statusCode).toBe(400);
    const nested = await request(app).post('/api/auth/login').send({ email: 'a@b.co', password: 'x', extra: { a: { $where: '1' } } });
    expect(nested.statusCode).toBe(400);
    const dotted = await request(app).post('/api/auth/login').send({ 'profile.role': 'admin', email: 'a@b.co', password: 'x' });
    expect(dotted.statusCode).toBe(400);
  });

  it('does not turn query strings into objects', async () => {
    const admin = await makeAdmin();
    const res = await request(app).get('/api/admin/bookings?status[$ne]=Pending').set(auth(admin.token));
    expect(res.statusCode).toBe(200);
    expect(res.body.total).toBe(0); // treated as the literal status "[object]", not an operator
  });

  it('sends security headers and hides the framework', async () => {
    const res = await request(app).get('/api/health');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(res.headers['strict-transport-security']).toMatch(/max-age/);
    expect(res.headers['content-security-policy']).toMatch(/default-src 'none'/);
    // Service photos must still load on the web app's domain.
    expect(res.headers['cross-origin-resource-policy']).toBe('cross-origin');
  });

  it('unexpected errors do not reveal internal details', async () => {
    const admin = await makeAdmin();
    const spy = jest.spyOn(User, 'countDocuments').mockRejectedValueOnce(new Error('connection string mongodb://secret@host'));
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await request(app).get('/api/admin/stats').set(auth(admin.token));
    expect(res.statusCode).toBe(500);
    expect(JSON.stringify(res.body)).not.toMatch(/secret|mongodb/);
    spy.mockRestore();
  });
});

describe('Bootstrap admins', () => {
  it('promotes existing accounts listed in ADMIN_EMAILS, and nobody else', async () => {
    const { promoteBootstrapAdmins } = await import('../src/data/setup');
    const a = await register('customer', 'Owner');
    const b = await register('customer', 'Someone');
    const emailA = (await User.findById(a.id))!.email;
    process.env.ADMIN_EMAILS = ` ${emailA.toUpperCase()} , missing@example.com`;
    expect(await promoteBootstrapAdmins()).toBe(1);
    expect((await User.findById(a.id))!.role).toBe('admin');
    expect((await User.findById(b.id))!.role).toBe('customer');
    expect(await promoteBootstrapAdmins()).toBe(0); // already admin
    delete process.env.ADMIN_EMAILS;
    expect(await promoteBootstrapAdmins()).toBe(0);
  });
});
