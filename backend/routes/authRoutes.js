import express from 'express';
import {
  login,
  getMe,
  logout,
  resetPassword,
  getImpersonationTargets,
  impersonateUser,
  stopImpersonation,
} from '../controllers/authController.js';
import { protect, allowPasswordResetSession, authorizeExact } from '../middleware/auth.js';
import {
  allowFeedback,
  getFeedbackStatus,
  guestFeedbackRateLimit,
  submitFeedback,
  submitGuestFeedback,
  manageFeedback,
} from '../controllers/managerFeedback.js';
import { loginRateLimit } from '../middleware/loginRateLimit.js';
import { validate } from '../middleware/validate.js';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { loginValidation } from '../utils/validators.js';

const router = express.Router();

router.get('/manager-feedback/status', asyncHandler(getFeedbackStatus));
router.post('/manager-feedback/guest', guestFeedbackRateLimit, asyncHandler(submitGuestFeedback));
router.post('/manager-feedback', allowFeedback, protect, authorizeExact('trainer'), asyncHandler(submitFeedback));
router.route('/manager-feedback')
  .get(protect, authorizeExact('admin'), asyncHandler(manageFeedback))
  .put(protect, authorizeExact('admin'), asyncHandler(manageFeedback));

router.post('/login', loginRateLimit, loginValidation, validate, asyncHandler(login));
router.post('/reset-password', allowPasswordResetSession, protect, asyncHandler(resetPassword));
router.get('/me', allowPasswordResetSession, protect, asyncHandler(getMe));
router.post('/logout', allowPasswordResetSession, protect, asyncHandler(logout));
router.get('/impersonation-targets', protect, asyncHandler(getImpersonationTargets));
router.post('/impersonate', protect, asyncHandler(impersonateUser));
router.post('/stop-impersonation', allowPasswordResetSession, protect, asyncHandler(stopImpersonation));

export default router;
