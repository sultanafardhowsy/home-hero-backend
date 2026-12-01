import express from 'express';
import { getCategories, createCategory, updateCategory, getPlans } from '../controllers/categoryController';
import { protect, requireRole } from '../middleware/authMiddleware';

export const categoryRouter = express.Router();
categoryRouter.get('/', getCategories);
categoryRouter.post('/', protect, requireRole('admin'), createCategory);
categoryRouter.patch('/:id', protect, requireRole('admin'), updateCategory);

export const planRouter = express.Router();
planRouter.get('/', getPlans);
