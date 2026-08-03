import express, { Request, Response } from 'express';
import { GoogleGenAI } from '@google/genai';

const router = express.Router();

// Initialize the Google Gen AI SDK
// It automatically uses process.env.GEMINI_API_KEY
const ai = new GoogleGenAI({});

router.post('/chat', async (req: Request, res: Response): Promise<void> => {
  try {
    const { message } = req.body;
    
    // Call Gemini API to get a chat response
    const response = await ai.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: `You are HomeHero, an AI assistant for a home service marketplace. A user asks: ${message}`,
    });

    res.json({ reply: response.text });
  } catch (error: any) {
    console.error('Error with AI Chat:', error);
    res.status(500).json({ error: 'Failed to process AI chat request' });
  }
});

router.post('/estimate', async (req: Request, res: Response): Promise<void> => {
    try {
      const { description } = req.body;
      // In a real app, we would process an image via base64 or a URL.
      // For this MVP, we will rely on a text description to simulate the estimator.
      
      const response = await ai.models.generateContent({
          model: 'gemini-2.5-flash',
          contents: `A user has requested a repair estimate for: "${description}". Provide a rough cost estimate breakdown in USD, required materials, and suggested professionals (e.g., Plumber, Electrician) formatted in JSON.`,
      });
  
      res.json({ estimate: response.text });
    } catch (error: any) {
      console.error('Error with AI Estimate:', error);
      res.status(500).json({ error: 'Failed to process AI estimate' });
    }
  });

export default router;
