import jwt from 'jsonwebtoken';
import User from '../models/User.js';
import { requiresFeedback } from './managerFeedback.js';
import { INITIAL_TRAINER_PASSWORD } from '../constants/trainerAuth.js';
import { isUsableTrainerOtp } from '../utils/trainerOtp.js';
import { isImpersonationTargetVisible } from '../utils/trainerEmployment.js';
import { setSessionCookie, clearSessionCookie } from '../utils/sessionCookie.js';
import { canImpersonate, IMPERSONATION_TARGET_ROLES, ROLES } from '../utils/roles.js';
import { APP_VERSION, SESSION_APP_VERSION } from '../utils/sessionVersion.js';
import { hydrateAcademicUser } from '../utils/academicAssignments.js';

const generateToken = (user, impersonator = null, demoOwner = null) => {
  const payload = {
    id: user._id,
    sv: user.sessionVersion ?? 1,
    av: SESSION_APP_VERSION,
    ...(impersonator ? { impersonatedBy: impersonator._id, impersonatorSv: impersonator.sessionVersion ?? 1 } : {}),
    ...(user.role === ROLES.DEMO || demoOwner ? { demo: true } : {}),
    ...(demoOwner ? { demoOwner: String(demoOwner._id), demoSv: demoOwner.sessionVersion ?? 1 } : {}),
  };
  return jwt.sign(payload, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN || '7d',
  });
};

const userResponse = (user, { impersonator = null, demoOwner = null } = {}) => ({
  appVersion: APP_VERSION,
  _id: user._id,
  name: user.name,
  email: user.email,
  role: user.role,
  isDemo: user.role === ROLES.DEMO || Boolean(demoOwner),
  demoAccountId: demoOwner ? String(demoOwner._id) : user.role === ROLES.DEMO ? String(user._id) : null,
  trainer: user.trainer,
  coordinatorSubjects: user.coordinatorSubjects || [],
  evaluatorSubjects: user.evaluatorSubjects || [],
  sessionVersion: user.sessionVersion ?? 1,
  mustResetPassword: Boolean(user.mustResetPassword),
  requiresPasswordReset: Boolean(user.mustResetPassword),
  impersonating: Boolean(impersonator),
  impersonator: impersonator
    ? {
        _id: impersonator._id,
        name: impersonator.name,
        email: impersonator.email,
        role: impersonator.role,
      }
    : null,
});

const sendSession = async (res, user, options = {}) => {
  await hydrateAcademicUser(user);
  setSessionCookie(res, generateToken(user, options.impersonator, options.demoOwner));
  res.set('Cache-Control', 'no-store');
  return res.json({ ...userResponse(user, options), feedbackRequired: await requiresFeedback(user, options.impersonator) });
};

export const login = async (req, res) => {
  const { email, password } = req.body;

  const user = await User.findOne({ email: email?.trim()?.toLowerCase() })
    .populate('trainer', 'name employeeId')
    .populate('coordinatorSubjects', 'name code')
    .populate('evaluatorSubjects', 'name code');
  if (!user) {
    return res.status(401).json({ message: 'Invalid email or password' });
  }

  if (!user.isActive) {
    return res.status(403).json({ message: 'Account is deactivated' });
  }

  if (user.mustResetPassword) {
    if (!isUsableTrainerOtp(user)) return res.status(401).json({ message: 'Invalid or expired code. Ask an administrator for a new code.' });
    const reserved = await User.updateOne({ _id: user._id, otpExpiresAt: { $gt: new Date() }, otpAttempts: { $lt: 5 } }, { $inc: { otpAttempts: 1 } });
    if (!reserved.modifiedCount || !(await user.matchPassword(password))) return res.status(401).json({ message: 'Invalid email or password' });
    const consumed = await User.updateOne({ _id: user._id, otpExpiresAt: user.otpExpiresAt }, { $set: { otpExpiresAt: null } });
    if (!consumed.modifiedCount) return res.status(401).json({ message: 'Code already used. Ask an administrator for a new code.' });
  } else if (!(await user.matchPassword(password)) || await user.matchPassword(INITIAL_TRAINER_PASSWORD)) {
    return res.status(401).json({ message: 'Invalid email or password' });
  }

  return sendSession(res, user);
};

export const getMe = async (req, res) => {
  const user = await User.findById(req.user._id)
    .select('-password')
    .populate('trainer', 'name employeeId department')
    .populate('coordinatorSubjects', 'name code')
    .populate('evaluatorSubjects', 'name code');
  await hydrateAcademicUser(user);
  res.json({
    ...user.toObject(),
    feedbackRequired: await requiresFeedback(user, req.impersonator),
    appVersion: APP_VERSION,
    isDemo: Boolean(req.isDemo),
    demoAccountId: req.demoAccountId || null,
    requiresPasswordReset: Boolean(user.mustResetPassword),
    impersonating: Boolean(req.impersonator),
    impersonator: req.impersonator
      ? {
          _id: req.impersonator._id,
          name: req.impersonator.name,
          email: req.impersonator.email,
          role: req.impersonator.role,
        }
      : null,
  });
};

export const resetPassword = async (req, res) => {
  if (req.impersonator) {
    return res.status(403).json({ message: 'Exit trainer view before changing a password.' });
  }
  const { newPassword, confirmPassword } = req.body;

  if (typeof newPassword !== 'string' || newPassword.length < 12 || Buffer.byteLength(newPassword, 'utf8') > 72) {
    return res.status(400).json({ message: 'Password must be between 12 and 72 characters' });
  }
  if (newPassword !== confirmPassword) {
    return res.status(400).json({ message: 'Passwords do not match' });
  }
  if (newPassword === INITIAL_TRAINER_PASSWORD) {
    return res.status(400).json({ message: 'Please choose a different password than the initial OTP' });
  }

  const user = await User.findById(req.user._id).populate('trainer', 'name employeeId');
  if (!user) {
    return res.status(404).json({ message: 'User not found' });
  }

  user.password = newPassword;
  user.mustResetPassword = false;
  user.sessionVersion = (user.sessionVersion || 1) + 1;
  user.otpExpiresAt = null;
  user.otpAttempts = 0;
  await user.save();

  return sendSession(res, user);
};

export const logout = async (req, res) => {
  const owner = req.impersonator || req.user;
  await User.updateOne({ _id: owner._id }, { $inc: { sessionVersion: 1 } });
  clearSessionCookie(res);
  res.json({ message: 'Logged out successfully' });
};

export const getImpersonationTargets = async (req, res) => {
  if (!canImpersonate(req.user.role)) {
    return res.status(403).json({ message: 'Not authorized to view trainer accounts' });
  }

  const trainers = await User.find({
    role: { $in: IMPERSONATION_TARGET_ROLES },
    isActive: true,
    trainer: { $exists: true, $ne: null },
  })
    .populate(
      'trainer',
      'name employeeId showInRoster employmentStatus resignationDate includeInAttendanceUntilMonth roleTransferEffectiveDate'
    )
    .select('name email trainer role')
    .sort({ name: 1 })
    .lean();

  const targets = trainers
    .filter((entry) => isImpersonationTargetVisible(entry.trainer))
    .map((entry) => ({
      _id: entry._id,
      name: entry.name,
      email: entry.email,
      role: entry.role,
      trainerId: entry.trainer._id,
      employeeId: entry.trainer.employeeId,
      employmentStatus: entry.trainer.employmentStatus || 'active',
    }));

  res.json({ targets });
};

export const impersonateUser = async (req, res) => {
  if (!canImpersonate(req.user.role)) {
    return res.status(403).json({ message: 'Not authorized to impersonate users' });
  }

  const { userId } = req.body;
  if (!userId) {
    return res.status(400).json({ message: 'userId is required' });
  }

  const targetUser = await User.findById(userId)
    .populate('trainer', 'name employeeId')
    .populate('coordinatorSubjects', 'name code')
    .populate('evaluatorSubjects', 'name code');
  if (!targetUser || !targetUser.isActive) {
    return res.status(404).json({ message: 'User not found' });
  }
  if (!IMPERSONATION_TARGET_ROLES.includes(targetUser.role)) {
    return res.status(400).json({
      message: 'Only trainer, subject coordinator, or evaluator accounts can be viewed',
    });
  }
  if (!targetUser.trainer) {
    return res.status(400).json({ message: 'User has no linked trainer profile' });
  }
  if (targetUser._id.toString() === req.user._id.toString()) {
    return res.status(400).json({ message: 'Already signed in as this user' });
  }

  const demoOwner = req.isDemo ? await User.findById(req.demoAccountId).select('-password') : null;
  return sendSession(res, targetUser, { impersonator: demoOwner || req.user, demoOwner });
};

export const stopImpersonation = async (req, res) => {
  if (!req.impersonator) {
    return res.status(400).json({ message: 'Not currently viewing as another trainer' });
  }

  const adminUser = await User.findById(req.impersonator._id).populate('trainer', 'name employeeId');
  if (!adminUser) {
    return res.status(404).json({ message: 'Original user not found' });
  }

  return sendSession(res, adminUser);
};
