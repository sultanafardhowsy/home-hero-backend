import express, { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import {
  searchListings,
  getListing,
  getListingSlots,
  getListingReviews,
  getSitemapEntries,
  getMyListings,
  createListing,
  updateListing,
  setListingStatus,
  deleteListing,
  addListingImage,
  removeListingImage,
  moderateListing,
} from '../controllers/listingController';
import { protect, requireRole } from '../middleware/authMiddleware';
import { MAX_IMAGE_BYTES } from '../services/imageService';
import { rateLimit } from '../services/rateLimitService';

const router = express.Router();

// Photos are kept in memory only long enough to check and store them.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_IMAGE_BYTES, files: 1 } });
const singleImage = (req: Request, res: Response, next: NextFunction) =>
  upload.single('image')(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError) {
      const tooLarge = err.code === 'LIMIT_FILE_SIZE';
      res.status(tooLarge ? 413 : 400).json({ code: tooLarge ? 'TOO_LARGE' : 'BAD_UPLOAD', message: tooLarge ? 'Photos must be 2 MB or smaller.' : 'Upload one photo at a time.' });
      return;
    }
    next(err);
  });

const provider = [protect, requireRole('provider')];

// "mine" must stay before "/:id".
router.get('/mine', ...provider, getMyListings);
router.get('/', searchListings);
router.get('/sitemap', getSitemapEntries);
router.get('/:id', getListing);
router.get('/:id/slots', getListingSlots);
router.get('/:id/reviews', getListingReviews);

router.post('/', ...provider, createListing);
router.patch('/:id', ...provider, updateListing);
router.patch('/:id/status', ...provider, setListingStatus);
router.delete('/:id', ...provider, deleteListing);
router.post('/:id/images', ...provider, rateLimit('upload', { max: 40, windowMs: 60 * 60_000, by: 'user' }), singleImage, addListingImage);
router.delete('/:id/images', ...provider, removeListingImage);

router.patch('/:id/moderation', protect, requireRole('admin'), moderateListing);

export default router;
