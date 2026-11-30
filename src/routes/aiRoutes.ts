import express, { NextFunction, Request, Response } from 'express';
import { GoogleGenAI } from '@google/genai';

const router = express.Router();

// Created on first use, so the server starts (and tests run) without a key.
let client: GoogleGenAI | null = null;
const getAI = (): GoogleGenAI | null => {
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!apiKey) return null;
  if (!client) client = new GoogleGenAI({ apiKey });
  return client;
};
const MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash';

const NOT_CONFIGURED = {
  code: 'AI_NOT_CONFIGURED',
  message: 'The AI assistant is not set up yet. Please try again later.',
};

// These routes are public and each call costs money, so cap request size and
// rate per IP. (On serverless hosting this is per instance: a soft limit.)
const MAX_INPUT = 1000;
const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 10;
const hits = new Map<string, { count: number; reset: number }>();

const rateLimit = (req: Request, res: Response, next: NextFunction): void => {
  const ip = String(req.headers['x-forwarded-for'] || req.ip || 'unknown').split(',')[0]!.trim();
  const now = Date.now();
  const entry = hits.get(ip);
  if (!entry || entry.reset < now) {
    hits.set(ip, { count: 1, reset: now + WINDOW_MS });
    if (hits.size > 5000) hits.clear(); // keep memory bounded
    return next();
  }
  if (entry.count >= MAX_PER_WINDOW) {
    res.status(429).json({ code: 'RATE_LIMITED', message: 'Too many requests. Please wait a minute and try again.' });
    return;
  }
  entry.count++;
  next();
};

const readText = (req: Request, field: string, res: Response): string | null => {
  const text = String(req.body?.[field] ?? '').trim();
  if (!text) {
    res.status(400).json({ message: `Please enter a ${field}.` });
    return null;
  }
  if (text.length > MAX_INPUT) {
    res.status(400).json({ message: `Please keep it under ${MAX_INPUT} characters.` });
    return null;
  }
  return text;
};

const aiFailed = (res: Response, error: any, what: string) => {
  console.error(`Error with AI ${what}:`, error?.message || error);
  res.status(502).json({ message: 'The AI service could not answer right now. Please try again shortly.' });
};

// POST /api/ai/chat  { message }
router.post('/chat', rateLimit, async (req: Request, res: Response): Promise<void> => {
  const ai = getAI();
  if (!ai) {
    res.status(503).json(NOT_CONFIGURED);
    return;
  }
  const message = readText(req, 'message', res);
  if (message === null) return;
  try {
    const response = await ai.models.generateContent({
      model: MODEL,
      contents: message,
      config: {
        systemInstruction:
          'You are HomeHero, a friendly assistant for a home-services marketplace (plumbing, electrical, cleaning, ' +
          'painting, gardening, AC, carpentry, pest control). Help users describe problems, pick the right service, ' +
          'and use the app. Keep answers short. Reply in the same language the user writes in.',
      },
    });
    res.json({ reply: response.text });
  } catch (error) {
    aiFailed(res, error, 'chat');
  }
});

// POST /api/ai/estimate  { description }
// Returns { estimate: <JSON string> } in the shape the estimator page expects.
router.post('/estimate', rateLimit, async (req: Request, res: Response): Promise<void> => {
  const ai = getAI();
  if (!ai) {
    res.status(503).json(NOT_CONFIGURED);
    return;
  }
  const description = readText(req, 'description', res);
  if (description === null) return;
  try {
    const response = await ai.models.generateContent({
      model: MODEL,
      contents: `Home repair request: """${description}"""`,
      config: {
        systemInstruction:
          'You estimate home repair costs for a home-services marketplace. Give a realistic rough estimate in USD. ' +
          'Write the text fields in the same language as the request. If the request is not about a home repair or ' +
          'service, set service to "Not a home repair request" and use zeros.',
        responseMimeType: 'application/json',
        responseJsonSchema: {
          type: 'object',
          properties: {
            service: { type: 'string', description: 'Short name of the job' },
            estimated_cost_range: {
              type: 'object',
              properties: {
                low_end: { type: 'number' },
                high_end: { type: 'number' },
                currency: { type: 'string' },
              },
              required: ['low_end', 'high_end', 'currency'],
            },
            cost_breakdown: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  item: { type: 'string' },
                  estimated_cost: { type: 'string', description: 'Cost range with the currency symbol, e.g. "$65 - $200"' },
                },
                required: ['item', 'estimated_cost'],
              },
            },
            required_materials: { type: 'array', items: { type: 'string' } },
            suggested_professionals: { type: 'array', items: { type: 'string' } },
          },
          required: ['service', 'estimated_cost_range', 'cost_breakdown', 'required_materials', 'suggested_professionals'],
        },
      },
    });
    res.json({ estimate: response.text });
  } catch (error) {
    aiFailed(res, error, 'estimate');
  }
});

export default router;
