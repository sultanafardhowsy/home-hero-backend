import mongoose from 'mongoose';

// Counters for rate limits, shared by every server instance (in-memory limits
// don't work on serverless hosting). MongoDB removes expired counters itself.
const rateLimitSchema = new mongoose.Schema({
  _id: { type: String }, // "<limit name>:<ip, user or email>"
  count: { type: Number, default: 0 },
  expiresAt: { type: Date, required: true },
});

rateLimitSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const RateLimit = mongoose.model('RateLimit', rateLimitSchema);
export default RateLimit;
