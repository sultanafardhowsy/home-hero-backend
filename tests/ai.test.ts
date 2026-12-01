import request from 'supertest';
import { app } from '../src/index';

describe('AI routes', () => {
  const original = process.env.GEMINI_API_KEY;
  afterEach(() => {
    if (original === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = original;
  });

  it('explains clearly when no Gemini key is configured', async () => {
    delete process.env.GEMINI_API_KEY;
    const res = await request(app).post('/api/ai/estimate').send({ description: 'Leaking kitchen tap' });
    expect(res.statusCode).toBe(503);
    expect(res.body.code).toBe('AI_NOT_CONFIGURED');
    expect(res.body.message).toMatch(/not set up/);
  });

  it('rate-limits repeated calls from the same address', async () => {
    process.env.FORCE_RATE_LIMITS = '1';
    delete process.env.GEMINI_API_KEY;
    const ip = '203.0.113.77';
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) {
      const res = await request(app).post('/api/ai/chat').set('X-Forwarded-For', ip).send({ message: 'hi' });
      codes.push(res.statusCode);
    }
    expect(codes.slice(0, 10).every((c) => c === 503)).toBe(true);
    expect(codes[10]).toBe(429);
    delete process.env.FORCE_RATE_LIMITS;
  });
});
