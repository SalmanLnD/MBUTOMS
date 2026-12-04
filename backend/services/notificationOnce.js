import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import Notification from '../models/Notification.js';

export const scheduledNotificationId = key => new mongoose.Types.ObjectId(createHash('sha256').update(key).digest('hex').slice(0, 24));
export const createNotificationOnce = async (key, data, model = Notification) => {
  try { await model.create({ ...data, _id: scheduledNotificationId(key) }); return true; }
  catch (error) { if (error.code === 11000) return false; throw error; }
};
