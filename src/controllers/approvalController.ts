// Provider approval: a provider uploads identity documents and asks to be
// approved; an admin approves once (or rejects with a reason). Until approved,
// customers can't see or book the provider's services.
import { Request, Response } from 'express';
import mongoose from 'mongoose';
import Provider from '../models/Provider';
import User from '../models/User';
import Listing from '../models/Listing';
import { getUser } from '../middleware/authMiddleware';
import { notifyUser } from '../services/notificationService';
import { audit } from '../services/auditService';
import { deleteDocument, ImageUploadError, serveDocument, uploadDocument } from '../services/imageService';

export const DOCUMENT_KINDS = ['national_id', 'trade_license', 'certificate', 'other'] as const;
const MAX_DOCUMENTS = 6;

/** What the provider (and admins) see about each document: never the storage path. */
const docView = (d: any) => ({ _id: d._id, kind: d.kind, contentType: d.contentType, size: d.size, uploadedAt: d.uploadedAt });

export const approvalView = (p: any) => ({
  approvalStatus: p.approvalStatus,
  approvalNote: p.approvalNote ?? null,
  submittedAt: p.submittedAt ?? null,
  reviewedAt: p.reviewedAt ?? null,
  documents: (p.documents || []).map(docView),
});

const myProvider = (req: Request) => Provider.findOne({ user: getUser(req)._id });

const notifyAdmins = async (input: { type: string; title: string; body: string; link: string }) => {
  const admins = await User.find({ role: 'admin', suspended: { $ne: true } }).select('_id').lean();
  await Promise.all(admins.map((a) => notifyUser(a._id, input)));
};

// GET /api/providers/me/approval  (provider)
export const getMyApproval = async (req: Request, res: Response): Promise<void> => {
  const provider = await myProvider(req);
  if (!provider) {
    res.status(404).json({ message: 'Provider profile not found' });
    return;
  }
  res.json(approvalView(provider));
};

// POST /api/providers/me/documents  (provider, multipart: file + kind)
export const uploadMyDocument = async (req: Request, res: Response): Promise<void> => {
  const provider = await myProvider(req);
  if (!provider) {
    res.status(404).json({ message: 'Provider profile not found' });
    return;
  }
  if (provider.approvalStatus === 'pending') {
    res.status(409).json({ message: 'Your documents are being reviewed. Please wait for the result.' });
    return;
  }
  const kind = String(req.body.kind || '');
  if (!(DOCUMENT_KINDS as readonly string[]).includes(kind)) {
    res.status(400).json({ message: 'Choose what kind of document this is' });
    return;
  }
  if (provider.documents.length >= MAX_DOCUMENTS) {
    res.status(409).json({ message: `You can upload at most ${MAX_DOCUMENTS} documents` });
    return;
  }
  try {
    const stored = await uploadDocument((req as any).file, String(provider._id));
    provider.documents.push({ kind, ...stored, uploadedAt: new Date() } as any);
    await provider.save();
    res.status(201).json(approvalView(provider));
  } catch (err) {
    if (err instanceof ImageUploadError) {
      res.status(err.status).json({ code: err.code, message: err.message });
      return;
    }
    throw err;
  }
};

// DELETE /api/providers/me/documents/:docId  (provider; not while under review)
export const deleteMyDocument = async (req: Request, res: Response): Promise<void> => {
  const provider = await myProvider(req);
  const doc = provider?.documents.id(String(req.params.docId));
  if (!provider || !doc) {
    res.status(404).json({ message: 'Document not found' });
    return;
  }
  if (provider.approvalStatus === 'pending') {
    res.status(409).json({ message: 'Your documents are being reviewed. Please wait for the result.' });
    return;
  }
  const path = doc.path;
  doc.deleteOne();
  await provider.save();
  await deleteDocument(path).catch(() => undefined);
  res.json(approvalView(provider));
};

// POST /api/providers/me/submit  (provider) — ask an admin to approve
export const submitForApproval = async (req: Request, res: Response): Promise<void> => {
  const provider = await myProvider(req);
  if (!provider) {
    res.status(404).json({ message: 'Provider profile not found' });
    return;
  }
  if (provider.approvalStatus === 'approved' || provider.approvalStatus === 'pending') {
    res.status(409).json({ message: provider.approvalStatus === 'approved' ? 'You are already approved' : 'Already sent for review' });
    return;
  }
  if (!provider.documents.some((d) => d.kind === 'national_id')) {
    res.status(400).json({ code: 'ID_REQUIRED', message: 'Upload a photo of your national ID first' });
    return;
  }
  provider.approvalStatus = 'pending';
  provider.submittedAt = new Date();
  provider.approvalNote = null;
  await provider.save();
  await notifyAdmins({
    type: 'approval',
    title: 'New provider to review',
    body: `${provider.businessName} sent their documents for approval.`,
    link: '/dashboard/admin?tab=approvals',
  });
  res.json(approvalView(provider));
};

// GET /api/providers/:id/documents/:docId  (the provider themselves, or an admin)
export const viewDocument = async (req: Request, res: Response): Promise<void> => {
  const user = getUser(req);
  if (!mongoose.isValidObjectId(req.params.id) || !mongoose.isValidObjectId(req.params.docId)) {
    res.status(400).json({ message: 'Invalid document' });
    return;
  }
  const provider = await Provider.findById(req.params.id).select('user documents');
  const doc = provider?.documents.id(String(req.params.docId));
  const allowed = user.role === 'admin' || (provider && String(provider.user) === String(user._id));
  if (!provider || !doc || !allowed) {
    res.status(404).json({ message: 'Document not found' });
    return;
  }
  if (user.role === 'admin') {
    await audit(req, 'provider.document.view', { type: 'provider', id: provider._id }, `Viewed a ${doc.kind} document`);
  }
  await serveDocument(doc.path, res);
};

// ---------------- admin ----------------

// GET /api/admin/approvals?status=pending|rejected|approved|draft  (admin)
export const listApprovals = async (req: Request, res: Response): Promise<void> => {
  const status = String(req.query.status || 'pending');
  const providers = await Provider.find({ approvalStatus: status as any })
    .sort({ submittedAt: 1, createdAt: 1 })
    .limit(100)
    .populate('user', 'name email phone createdAt')
    .lean();
  const counts = await Listing.aggregate([
    { $match: { provider: { $in: providers.map((p) => p._id) } } },
    { $group: { _id: '$provider', count: { $sum: 1 } } },
  ]);
  const byId = new Map(counts.map((c) => [String(c._id), c.count]));
  res.json(
    providers.map((p) => ({
      _id: p._id,
      businessName: p.businessName,
      serviceArea: p.serviceArea,
      experience: p.experience,
      bio: p.bio,
      user: p.user,
      listings: byId.get(String(p._id)) || 0,
      createdAt: (p as any).createdAt,
      ...approvalView(p),
    }))
  );
};

// PATCH /api/admin/providers/:id/approval  { decision: 'approve' | 'reject', note }  (admin)
export const decideApproval = async (req: Request, res: Response): Promise<void> => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    res.status(400).json({ message: 'Invalid provider id' });
    return;
  }
  const decision = req.body.decision;
  const note = String(req.body.note || '').trim().slice(0, 1000);
  if (decision !== 'approve' && decision !== 'reject') {
    res.status(400).json({ message: 'Decision must be approve or reject' });
    return;
  }
  if (decision === 'reject' && !note) {
    res.status(400).json({ message: 'Tell the provider what to fix' });
    return;
  }
  const provider = await Provider.findById(req.params.id);
  if (!provider) {
    res.status(404).json({ message: 'Provider not found' });
    return;
  }
  // Approval happens once; after that, admins suspend accounts instead.
  if (provider.approvalStatus === 'approved') {
    res.status(409).json({ message: 'This provider is already approved' });
    return;
  }

  provider.approvalStatus = decision === 'approve' ? 'approved' : 'rejected';
  provider.approvalNote = decision === 'reject' ? note : null;
  provider.reviewedAt = new Date();
  if (decision === 'approve') provider.verified = true;
  await provider.save();

  await notifyUser(
    provider.user,
    decision === 'approve'
      ? { type: 'approval', title: 'You are approved!', body: 'Customers can now find and book your services.', link: '/dashboard/provider' }
      : { type: 'approval', title: 'Your documents need changes', body: note, link: '/dashboard/provider' }
  );
  await audit(
    req,
    `provider.${decision}`,
    { type: 'provider', id: provider._id },
    `${decision === 'approve' ? 'Approved' : 'Rejected'} ${provider.businessName}`,
    note ? { note } : undefined
  );
  res.json({ _id: provider._id, businessName: provider.businessName, verified: provider.verified, ...approvalView(provider) });
};
