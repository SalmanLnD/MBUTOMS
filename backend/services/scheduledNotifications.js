import { createNotificationOnce } from './notificationOnce.js';
export { createNotificationOnce, scheduledNotificationId } from './notificationOnce.js';
import { sendAfhAttendanceReminders } from './afhAttendanceReminders.js';
import User from '../models/User.js';
import { getIstNowParts } from '../utils/liveTrainerVenues.js';
import { buildTopicTrackerSessions } from '../utils/topicTrackerSessions.js';
import { FEEDBACK_ANNOUNCEMENT } from '../utils/feedbackAnnouncement.js';
import { getCoordinatorSubjectIds } from '../utils/subjectCoordinatorAccess.js';

const getActor = async () => User.findOne({ role: 'admin', isActive: true }).select('_id name role').lean();
export const publishFeedbackAnnouncement = async (deps = {}) => {
  const actor = await (deps.actor || getActor)();
  if (!actor) return { sent: 0 };
  const users = await (deps.users || (() => User.find({ isActive: true, role: { $ne: 'demo' } }).select('_id').lean()))();
  let sent = 0;
  for (const user of users) if (await (deps.create || createNotificationOnce)(`announcement:${FEEDBACK_ANNOUNCEMENT.id}:${user._id}`, {
    recipient: user._id, actor: actor._id, actorName: actor.name, actorRole: actor.role,
    action: 'announced', resource: 'TOMS announcement', message: 'Your feedback has helped shape TOMS! Tap to read our updates and a little thank-you from Salman. 💙',
    entityPath: `/dashboard?announcement=${FEEDBACK_ANNOUNCEMENT.id}`,
  })) sent++;
  return { sent };
};

export const groupPendingTrackerSessions = (sessions = []) => {
  const groups = new Map();
  for (const session of sessions) {
    if (session.trackerStatus === 'closed') continue;
    // Campus replacements own the reminder; external replacements have no account.
    if (session.isReplacementAssignment && !session.replacementTrainerId) continue;
    const trainer = String(session.replacementTrainerId || session.trainerId || '');
    if (!trainer) continue;
    if (!groups.has(trainer)) groups.set(trainer, new Map());
    groups.get(trainer).set(String(session.scheduleId), session);
  }
  return new Map([...groups].map(([trainer, slots]) => [trainer, [...slots.values()]]));
};
export const sendTopicTrackerReminders = async (now = new Date(), deps = {}) => {
  const clock = getIstNowParts(now);
  if (clock.minutes < 18 * 60) return { sent: 0, skipped: true };
  const actor = await (deps.actor || getActor)();
  if (!actor) return { sent: 0, skipped: true };
  const { sessions } = await (deps.sessions || buildTopicTrackerSessions)({ date: clock.dateKey, user: { role: 'admin' }, lite: true });
  const groups = groupPendingTrackerSessions(sessions);
  if (!groups.size) return { sent: 0, date: clock.dateKey };
  const users = await (deps.users || (() => User.find({ isActive: true, role: { $ne: 'demo' }, $or: [
    { role: { $in: ['admin', 'subject_coordinator'] } },
    { trainer: { $in: [...groups.keys()] } }, { role: { $in: ['admin', 'manager', 'campus_manager'] }, assistantTrainer: { $in: [...groups.keys()] } },
  ] }).select('_id trainer assistantTrainer role coordinatorSubjects').lean()))();
  let sent = 0;
  for (const user of users) {
    const trainerId = String(user.trainer || user.assistantTrainer || ''), pending = groups.get(trainerId);
    if (!pending?.length) continue;
    const target = pending[0], params = new URLSearchParams({ date: clock.dateKey, trainer: trainerId, schedule: String(target.scheduleId), subject: String(target.subjectId || '') });
    const labels = pending.map(slot => [slot.slot, slot.branchYearSection].filter(Boolean).join(' · ')).filter(Boolean).join('; ');
    const message = `Hi! You still have ${pending.length} unclosed topic tracker${pending.length === 1 ? '' : 's'} for today's classes (${clock.dateKey}). Please close ${pending.length === 1 ? 'it' : 'them'} when you can.${labels ? ` Classes: ${labels.slice(0, 300)}.` : ''}`;
    if (await (deps.create || createNotificationOnce)(`tracker-reminder:${clock.dateKey}:${user._id}`, {
      recipient: user._id, actor: actor._id, actorName: 'TOMS', actorRole: actor.role,
      action: 'reminded', resource: 'topic tracker reminder', message, entityPath: `/topic-tracker?${params}`,
    })) sent++;
  }
  for (const user of users) {
    if (!['admin', 'subject_coordinator'].includes(user.role)) continue;
    const subjectIds = new Set(getCoordinatorSubjectIds(user));
    const scopedGroups = user.role === 'admin' ? groups : groupPendingTrackerSessions(
      sessions.filter(session => subjectIds.has(String(session.subjectId || '')))
    );
    if (!scopedGroups.size) continue;
    const rows = [...scopedGroups].map(([trainerId, slots]) => ({
      name: slots[0].replacementTrainerName || slots[0].trainerName || `Trainer ${trainerId}`,
      count: slots.length,
    })).sort((a, b) => a.name.localeCompare(b.name));
    const total = rows.reduce((sum, row) => sum + row.count, 0);
    const message = `Pending topic trackers for today's classes (${clock.dateKey})${user.role === 'subject_coordinator' ? ' in your assigned subjects' : ''}: ${total} pending slot${total === 1 ? '' : 's'} across ${rows.length} trainer${rows.length === 1 ? '' : 's'}.\n${rows.map(row => `${row.name}: ${row.count} pending slot${row.count === 1 ? '' : 's'}`).join('\n')}`;
    if (await (deps.create || createNotificationOnce)(`tracker-summary:${clock.dateKey}:${user._id}`, {
      recipient: user._id, actor: actor._id, actorName: 'TOMS', actorRole: actor.role,
      action: 'reminded', resource: 'pending topic tracker summary', message,
      entityPath: `/topic-tracker?${new URLSearchParams({ date: clock.dateKey })}`,
    })) sent++;
  }
  return { sent, date: clock.dateKey };
};

// Existing Render keep-awake health pings keep the service running. On restart
// after 18:00 IST, retry today's reminders; deterministic IDs prevent duplicates.
export const shouldStartAfhReminders = (clock, startedDate = '') => clock.minutes >= 1080
  && (clock.minutes < 1140 || startedDate === clock.dateKey);
export const startScheduledNotifications = () => {
  let running = false, reminderDate = '', announcementAt = 0;
  let afhRunning = false, afhReminderDate = '';
  let afhStartedDate = '';
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const now = new Date(), clock = getIstNowParts(now);
      if (shouldStartAfhReminders(clock, afhStartedDate)
        && !afhRunning && afhReminderDate !== clock.dateKey) {
        afhRunning = true;
        afhStartedDate = clock.dateKey;
        // HRMS can be slow; do not delay the existing tracker/announcement jobs.
        void sendAfhAttendanceReminders(now).then(result => {
          if (!result.skipped && !result.retry) afhReminderDate = clock.dateKey;
        }).catch(() => console.warn('HRMS attendance reminders will retry on the next minute.'))
          .finally(() => { afhRunning = false; });
      }
      if (now.getTime() - announcementAt > 3600000) {
        await publishFeedbackAnnouncement(); announcementAt = now.getTime();
      }
      if (clock.minutes >= 1080 && reminderDate !== clock.dateKey) {
        const result = await sendTopicTrackerReminders(now);
        if (!result.skipped) reminderDate = clock.dateKey;
      }
    } catch { console.warn('Scheduled TOMS notifications will retry on the next minute.'); }
    finally { running = false; }
  };
  void tick();
  const timer = setInterval(tick, 60000); timer.unref();
  return () => clearInterval(timer);
};
