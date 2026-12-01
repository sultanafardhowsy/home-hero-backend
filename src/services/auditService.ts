import type { Request } from 'express';
import AuditLog from '../models/AuditLog';
import { getUser } from '../middleware/authMiddleware';

/**
 * Records an admin action. Never throws: a failed log entry must not undo the
 * action, but it is reported in the server logs.
 */
export const audit = async (
  req: Request,
  action: string,
  target: { type: string; id: unknown },
  summary: string,
  details?: Record<string, unknown>
) => {
  try {
    const user = getUser(req);
    await AuditLog.create({
      actor: user?._id,
      actorName: user?.name,
      action,
      targetType: target.type,
      targetId: target.id == null ? null : String(target.id),
      summary: summary.slice(0, 500),
      details: details ?? null,
      ip: String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0]!.trim() || null,
    });
  } catch (err) {
    console.error('Audit log failed:', err);
  }
};
