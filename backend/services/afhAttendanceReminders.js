import User from '../models/User.js';
import Trainer from '../models/Trainer.js';
import AfhAttendanceSnapshot from '../models/AfhAttendanceSnapshot.js';
import { getIstNowParts } from '../utils/liveTrainerVenues.js';
import { activeAfhTrainerFilter, createAfhSource, filterAfhRecords, saveAfhSnapshot } from './afhAttendanceService.js';
import { createNotificationOnce } from './notificationOnce.js';

const source = createAfhSource();
const missingPunch = value => !String(value || '').trim() || /^(?:[-—–]+|n\/?a)$/i.test(String(value).trim());
export function afhPendingReason(record) {
  const status = String(record.status || '').trim().toLowerCase();
  if (!['absent', 'incomplete', 'present'].includes(status)) return '';
  // HRMS can explicitly approve a full day without physical punch timestamps.
  if (status === 'present' && /\bapprove(?:d)? for all day\b/i.test(record.comments || '')) return '';
  const missing = [];
  if (missingPunch(record.punch_in)) missing.push('punch-in');
  if (missingPunch(record.punch_out)) missing.push('punch-out');
  if (status === 'present' && !missing.length) return '';
  return [status === 'absent' ? 'Absent' : status === 'incomplete' ? 'Incomplete' : '',
    missing.length ? `missing ${missing.join(' and ')}` : ''].filter(Boolean).join('; ');
}

export function groupAfhPending(records, trainers, today) {
  const activeIds = new Set(trainers.map(trainer => String(trainer.employeeId)));
  const groups = new Map();
  for (const record of records) {
    if (!activeIds.has(record.associate_id) || record.date < '2026-11-01' || record.date > today) continue;
    const reason = afhPendingReason(record);
    if (!reason) continue;
    if (!groups.has(record.associate_id)) groups.set(record.associate_id, new Map());
    groups.get(record.associate_id).set(record.date, { date: record.date, reason });
  }
  return new Map([...groups].map(([id, days]) => [id, [...days.values()].sort((a, b) => a.date.localeCompare(b.date))]));
}

// Revalidate every integration date before notifying, including previously
// complete records which HRMS may have corrected retrospectively. On retries,
// reuse dates already verified after today's 18:00 cutoff.
export async function sendAfhAttendanceReminders(now = new Date(), deps = {}) {
  const clock = getIstNowParts(now);
  if (clock.minutes < 18 * 60) return { sent: 0, skipped: true };
  if (!deps.source && (!process.env.ATTENDANCE_HRMS_EXPORT_URL || !process.env.ATTENDANCE_SHARE_API_KEY)) return { sent: 0, skipped: true };
  const actor = await (deps.actor || (() => User.findOne({ role: 'admin', isActive: true }).select('_id name role').lean()))();
  if (!actor) return { sent: 0, skipped: true };
  const trainers = await (deps.trainers || (() => Trainer.find(activeAfhTrainerFilter).select('_id employeeId name').lean()))();
  if (!trainers.length) return { sent: 0 };
  const snapshots = await (deps.snapshots || (() => AfhAttendanceSnapshot.find({ date: { $gte: '2026-11-01', $lte: clock.dateKey } }).lean()))();
  const cutoff = Date.parse(`${clock.dateKey}T12:30:00Z`);
  const verified = new Map(snapshots.filter(day => new Date(day.syncedAt).getTime() >= cutoff).map(day => [day.date, day]));
  const dates = [];
  for (const date = new Date('2026-11-01T00:00:00Z'); date.toISOString().slice(0, 10) <= clock.dateKey; date.setUTCDate(date.getUTCDate() + 1)) {
    dates.push(date.toISOString().slice(0, 10));
  }
  const pendingDates = dates.filter(date => !verified.has(date)).reverse();
  const checked = new Map(verified), failed = new Set();
  const refresh = deps.source || source;
  async function worker() {
    for (let date; (date = pendingDates.shift());) {
      try {
        const { payload, syncedAt } = await refresh(date, date);
        const filtered = filterAfhRecords(payload, date, date, trainers);
        await (deps.save || (day => saveAfhSnapshot(AfhAttendanceSnapshot, day)))({ date, records: filtered, syncedAt: new Date(syncedAt) });
        checked.set(date, { date, records: filtered, syncedAt });
      } catch { failed.add(date); }
    }
  }
  await Promise.all([worker(), worker()]);
  if (failed.size) return { sent: 0, date: clock.dateKey, checkedDates: dates.length, failedDates: [...failed], retry: true };
  // Re-read membership/accounts after slow HRMS requests: transfers and inactive
  // accounts must not receive a reminder based on the earlier roster.
  const currentTrainers = await (deps.trainers || (() => Trainer.find(activeAfhTrainerFilter).select('_id employeeId name').lean()))();
  const currentTime = deps.now || (() => new Date());
  const pendingGroups = () => groupAfhPending([...checked.values()].flatMap(day => day.records), currentTrainers, clock.dateKey);
  const candidateDates = () => [...new Set([clock.dateKey, ...[...pendingGroups().values()].flat().map(day => day.date)])];
  const staleDates = () => candidateDates().filter(date => new Date(checked.get(date)?.syncedAt).getTime() < currentTime().getTime() - 5 * 60000);
  pendingDates.push(...staleDates());
  if (pendingDates.length) await Promise.all([worker(), worker()]);
  const stillStale = staleDates();
  if (failed.size || stillStale.length) return { sent: 0, date: clock.dateKey, retry: true, failedDates: [...new Set([...failed, ...stillStale])] };
  const groups = pendingGroups();
  const trainerById = new Map(currentTrainers.map(trainer => [String(trainer._id), trainer]));
  const users = await (deps.users || (() => User.find({ isActive: true, role: { $ne: 'demo' }, $or: [
    { trainer: { $in: currentTrainers.map(trainer => trainer._id) } },
    { role: { $in: ['admin', 'manager', 'campus_manager'] }, assistantTrainer: { $in: currentTrainers.map(trainer => trainer._id) } },
  ] }).select('_id role trainer assistantTrainer').lean()))();
  let sent = 0;
  for (const user of users) {
    const trainer = trainerById.get(String(user.trainer || user.assistantTrainer || ''));
    if (!trainer) continue;
    const employeeId = String(trainer.employeeId);
    const pending = groups.get(employeeId);
    if (!pending?.length) continue;
    const message = `Hi ${trainer.name}, please regularize these ${pending.length} pending HRMS attendance date${pending.length === 1 ? '' : 's'}:\n`
      + pending.map(day => `${day.date}: ${day.reason}`).join('\n')
      + '\nPlease update the missing punches or submit attendance regularization in HRMS.';
    if (await (deps.create || createNotificationOnce)(`afh-reminder:${clock.dateKey}:${user._id}`, {
      recipient: user._id, actor: actor._id, actorName: 'TOMS', actorRole: actor.role,
      action: 'reminded', resource: 'HRMS attendance reminder', message,
      pushMessage: `${pending.length} pending HRMS attendance date${pending.length === 1 ? '' : 's'} need regularization. Open your TOMS notifications for the full date list.`,
      entityPath: '/dashboard',
    })) sent++;
  }
  return { sent, date: clock.dateKey, checkedDates: dates.length, failedDates: [...failed], retry: failed.size > 0 };
}
