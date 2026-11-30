// Vercel entry point: every request is routed here (see vercel.json) and handled
// by the Express app as a serverless function. socket.io isn't available on Vercel,
// so live chat is off there and the frontend polls for notifications instead.
import { app } from '../src/index';

export default app;
