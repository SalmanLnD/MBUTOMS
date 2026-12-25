import mongoose from 'mongoose';
import AppSetting from '../models/AppSetting.js';

const key = 'manager_feedback_open';
const answer = { type: String, required: true, maxlength: 5000 };
// The account ID is the primary key, including across terms and simultaneous submits.
export const ManagerFeedback = mongoose.model('ManagerFeedback', new mongoose.Schema({
  _id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  growth: answer,
  improve: answer,
}, { timestamps: true }));

export const GuestManagerFeedback = mongoose.model('GuestManagerFeedback', new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 120 },
  growth: answer,
  improve: answer,
}, { timestamps: true }));

const isOpen = async () => Boolean(await AppSetting.exists({ key, value: true }));
export const requiresFeedback = async (user, impersonator) =>
  user.role === 'trainer' && !impersonator && await isOpen()
  && !(await ManagerFeedback.exists({ _id: user._id }));

export const allowFeedback = (req, res, next) => {
  req.feedbackSubmission = true;
  next();
};

const validateAnswers = (body) => {
  const answers = {};
  for (const field of ['growth', 'improve']) {
    const value = body?.[field];
    if (typeof value !== 'string' || value.length > 5000 ||
        value.split(/\s+/u).filter(word => /\p{L}/u.test(word)).length < 10) {
      return { error: 'Write at least 10 words in each answer, up to 5,000 characters each.' };
    }
    answers[field] = value.trim();
  }
  return { answers };
};

const guestAttempts = new Map();
export const guestFeedbackRateLimit = (req, res, next) => {
  const now = Date.now();
  for (const [ip, entry] of guestAttempts) if (entry.until <= now) guestAttempts.delete(ip);
  const ip = req.ip || 'unknown';
  let entry = guestAttempts.get(ip);
  if (!entry) {
    if (guestAttempts.size >= 10000) return res.status(429).json({ message: 'Too many submissions. Please try again later.' });
    entry = { count: 0, until: now + 15 * 60 * 1000 };
    guestAttempts.set(ip, entry);
  }
  if (entry.count >= 15) {
    res.set('Retry-After', String(Math.ceil((entry.until - now) / 1000)));
    return res.status(429).json({ message: 'Too many submissions. Please try again later.' });
  }
  entry.count += 1;
  return next();
};

export const getFeedbackStatus = async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ open: await isOpen() });
};

export const submitFeedback = async (req, res) => {
  if (!(await isOpen())) return res.status(409).json({ message: 'Feedback has closed. Reload to continue.' });
  const { answers, error } = validateAnswers(req.body);
  if (error) return res.status(400).json({ message: error });
  await ManagerFeedback.updateOne({ _id: req.user._id }, { $setOnInsert: answers },
    { upsert: true, timestamps: false, runValidators: true });
  res.status(204).end();
};

export const submitGuestFeedback = async (req, res) => {
  if (!(await isOpen())) return res.status(409).json({ message: 'Feedback form is currently closed.' });
  const rawName = req.body?.name;
  const name = typeof rawName === 'string' ? rawName.trim() : '';
  if (name.length < 2 || name.length > 120) {
    return res.status(400).json({ message: 'Enter your name (2 to 120 characters).' });
  }
  const { answers, error } = validateAnswers(req.body);
  if (error) return res.status(400).json({ message: error });
  await GuestManagerFeedback.create({ name, ...answers });
  res.status(204).end();
};

export const manageFeedback = async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (req.isDemo || req.user.isDemo) return res.sendStatus(403);
  if (req.method === 'PUT') {
    const open = req.body?.open;
    if (typeof open !== 'boolean') return res.sendStatus(400);
    await AppSetting.updateOne({ key }, { $set: { value: open } }, { upsert: true });
    return res.json({ open });
  }
  const [trainerResponses, guestResponses] = await Promise.all([
    ManagerFeedback.find().populate('_id', 'name').lean(),
    GuestManagerFeedback.find().sort({ createdAt: -1 }).lean(),
  ]);
  const responses = [
    ...trainerResponses.map(({ _id, growth, improve }) => ({ name: _id?.name || 'Former trainer', growth, improve })),
    ...guestResponses.map(({ name, growth, improve }) => ({ name, growth, improve, guest: true })),
  ];
  res.json({ open: await isOpen(), responses });
};
