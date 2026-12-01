import mongoose from 'mongoose';

// Who did what, and when. Written for every admin action; there is no API to
// change or delete entries.
const auditLogSchema = new mongoose.Schema(
  {
    actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    actorName: { type: String },
    action: { type: String, required: true }, // e.g. 'provider.approve', 'dispute.resolve'
    targetType: { type: String }, // 'provider' | 'user' | 'booking' | ...
    targetId: { type: String },
    summary: { type: String, maxlength: 500 },
    details: { type: mongoose.Schema.Types.Mixed },
    ip: { type: String },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

auditLogSchema.index({ createdAt: -1 });
auditLogSchema.index({ action: 1, createdAt: -1 });

const AuditLog = mongoose.model('AuditLog', auditLogSchema);
export default AuditLog;
