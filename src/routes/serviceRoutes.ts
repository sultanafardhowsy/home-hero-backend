import express from 'express';
import {
  getServices,
  getServiceProviders,
  createService,
  updateService,
} from '../controllers/serviceController';
import { protect, requireRole } from '../middleware/authMiddleware';

const router = express.Router();

router.get('/', getServices);
router.get('/:id/providers', getServiceProviders);
router.post('/', protect, requireRole('admin'), createService);
router.patch('/:id', protect, requireRole('admin'), updateService);

export default router;
