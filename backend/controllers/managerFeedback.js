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

const isOpen = async () => Boolean(await AppSetting.exists({ key, value: true }));
export const requiresFeedback = async (user, impersonator) =>
  user.role === 'trainer' && !impersonator && await isOpen()
  && !(await ManagerFeedback.exists({ _id: user._id }));

export const allowFeedback = (req, res, next) => {
  req.feedbackSubmission = true;
  next();
};

export const submitFeedback = async (req, res) => {
  if (!(await isOpen())) return res.status(409).json({ message: 'Feedback has closed. Reload to continue.' });
  const answers = {};
  for (const field of ['growth', 'improve']) {
    const value = req.body?.[field];
    if (typeof value !== 'string' || value.length > 5000 ||
        value.split(/\s+/u).filter(word => /\p{L}/u.test(word)).length < 10) {
      return res.status(400).json({ message: 'Write at least 10 words in each answer, up to 5,000 characters each.' });
    }
    answers[field] = value.trim();
  }
  await ManagerFeedback.updateOne({ _id: req.user._id }, { $setOnInsert: answers },
    { upsert: true, timestamps: false, runValidators: true });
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
  const responses = await ManagerFeedback.find().populate('_id', 'name').lean();
  res.json({ open: await isOpen(), responses: responses.map(({ _id, growth, improve }) =>
    ({ name: _id?.name || 'Former trainer', growth, improve })) });
};
