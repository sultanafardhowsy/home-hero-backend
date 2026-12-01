import express from 'express';
import {
  getAdminStats,
  getUsers,
  updateUser,
  updateProvider,
  getBookings,
  getPendingPayouts,
  markPaidOut,
} from '../controllers/adminController';
import { protect, requireRole } from '../middleware/authMiddleware';
import { listApprovals, decideApproval } from '../controllers/approvalController';
import { listDisputes, resolveDispute } from '../controllers/disputeController';
import {
  listAllCategories,
  listAllPlans,
  updatePlan,
  getSettings,
  updateSettings,
  getAuditLog,
} from '../controllers/adminCatalogController';

const router = express.Router();

router.use(protect, requireRole('admin'));
router.get('/stats', getAdminStats);
router.get('/users', getUsers);
router.patch('/users/:id', updateUser);
router.patch('/providers/:id', updateProvider);
router.get('/bookings', getBookings);
router.get('/payouts', getPendingPayouts);
router.patch('/payments/:id/payout', markPaidOut);
router.get('/approvals', listApprovals);
router.patch('/providers/:id/approval', decideApproval);
router.get('/disputes', listDisputes);
router.patch('/disputes/:id/resolve', resolveDispute);
router.get('/categories', listAllCategories);
router.get('/plans', listAllPlans);
router.patch('/plans/:key', updatePlan);
router.get('/settings', getSettings);
router.patch('/settings', updateSettings);
router.get('/audit', getAuditLog);

export default router;
