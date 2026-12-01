import express from 'express';
import { legacyGetServices, legacyGetServiceProviders } from '../controllers/categoryController';

// Compatibility routes for the frontend from before Phase A. New code uses
// /api/categories and /api/listings.
const router = express.Router();

router.get('/', legacyGetServices);
router.get('/:id/providers', legacyGetServiceProviders);

export default router;
