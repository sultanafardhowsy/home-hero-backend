import express from 'express';
import {
  getProviders,
  getProviderById,
  getMyProfile,
  updateMyProfile,
} from '../controllers/providerController';
import { getProviderReviews } from '../controllers/reviewController';
import { protect, requireRole } from '../middleware/authMiddleware';
import multer from 'multer';
import { NextFunction, Request, Response } from 'express';
import {
  getMyApproval,
  uploadMyDocument,
  deleteMyDocument,
  submitForApproval,
  viewDocument,
} from '../controllers/approvalController';
import { MAX_DOCUMENT_BYTES } from '../services/imageService';
import { getProviderInsights } from '../controllers/extrasController';
import { rateLimit } from '../services/rateLimitService';

// Documents are kept in memory only long enough to check and store them privately.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_DOCUMENT_BYTES, files: 1 } });
const singleFile = (req: Request, res: Response, next: NextFunction) =>
  upload.single('file')(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError) {
      const tooLarge = err.code === 'LIMIT_FILE_SIZE';
      res.status(tooLarge ? 413 : 400).json({ code: tooLarge ? 'TOO_LARGE' : 'BAD_UPLOAD', message: tooLarge ? 'Documents must be 5 MB or smaller.' : 'Upload one file at a time.' });
      return;
    }
    next(err);
  });
const provider = [protect, requireRole('provider')];

const router = express.Router();

// /me must stay before /:id
router.get('/me', protect, requireRole('provider'), getMyProfile);
router.patch('/me', protect, requireRole('provider'), updateMyProfile);
router.put('/me', protect, requireRole('provider'), updateMyProfile);
router.get('/me/approval', ...provider, getMyApproval);
router.get('/me/insights', ...provider, getProviderInsights);
router.post('/me/documents', ...provider, rateLimit('document', { max: 20, windowMs: 60 * 60_000, by: 'user' }), singleFile, uploadMyDocument);
router.delete('/me/documents/:docId', ...provider, deleteMyDocument);
router.post('/me/submit', ...provider, submitForApproval);

router.get('/', getProviders);
router.get('/:id', getProviderById);
router.get('/:id/reviews', getProviderReviews);
router.get('/:id/documents/:docId', protect, viewDocument);

export default router;
