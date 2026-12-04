import { readMarkEntries, readClassStudents } from './aiMarkEntries.js';
import { canWriteAiTopicTracker, submitAiTopicTracker } from './aiTopicTracker.js';
import { TRAINER_ATTENDANCE_TYPES } from '../utils/trainerAttendanceTypes.js';
import Trainer from '../models/Trainer.js';
import Subject from '../models/Subject.js';
import Venue from '../models/Venue.js';
import Leave from '../models/Leave.js';
import { FULL_ACCESS_ROLES, MANAGEMENT_ROLES, ROLES, isAuthorizedRole } from '../utils/roles.js';
import { coordinatorCanAccessTrainer, isSubjectCoordinator, getCoordinatorSubjectIds, buildTrainerFilterForCoordinatorSubjects } from '../utils/subjectCoordinatorAccess.js';
import { excludeArchivedExternalTrainers } from '../utils/externalTrainerArchive.js';
import { getIstNowParts, buildLiveTrainerVenues } from '../utils/liveTrainerVenues.js';
import { computeClassHandlingHoursBatch } from '../utils/trainerClassHoursBatch.js';
import { getLeaves } from '../controllers/leaveController.js';
import { getSpecialClasses } from '../controllers/scheduleController.js';
import { getClasses } from '../controllers/classController.js';
import { getTopicTrackerSessions, getTopicTrackerClassSummary, getTopicTrackerPendingBacklog } from '../controllers/topicTrackerController.js';
import { buildTrainerAttendanceGridPayload, getTrainerPunchInLogs } from '../controllers/trainerAttendanceController.js';
import { toAttendanceDateKey, normalizeAttendanceDate, getAttendanceCalendarDates } from '../utils/attendanceDates.js';
import { getWeekRangeForDate } from '../utils/specialClass.js';
import { loadOfficialHolidayMap } from '../utils/officialHolidays.js';
import { getLeaveOverlapFilter } from '../utils/leaveDateRange.js';
import { getLeaveClassExclusionsForRange, getUncancelledScheduleDateKeys } from '../utils/leaveAffectedClasses.js';
import { applyOwnershipFloorsToLeaves } from '../utils/trainerTimetableOwnership.js';
import { dedupeReplacementsBySchedule } from '../utils/leaveReplacements.js';
import { filterSchedulesActiveOnDate } from '../utils/activeSchedulesForDate.js';
import TrainerObservation from '../models/TrainerObservation.js';
import { hasFullObservationAccess, hasEvaluatorObservationAccess, buildTrainerFilterForEvaluator } from '../utils/evaluatorAccess.js';
import { cycleKeyForAttendanceDate, getPlpCycleRange } from '../utils/plpCycles.js';

import { buildTrainerAvailabilityForRange, WORK_DAY_START, WORK_DAY_END } from '../utils/trainerAvailability.js';
import { mergeRosterFilter } from '../utils/rosterFilter.js';
import { buildHourlyTrainerAvailability } from '../utils/hourlyTrainerAvailability.js';

const id = (value) => String(value?._id || value || '');
const trainerInfo = (trainer) => trainer ? { name: trainer.name, employeeId: trainer.employeeId || '' } : null;
const denied = () => ({ error: 'forbidden', message: 'You are not authorized to view this data.' });
const notFound = (kind) => ({ error: 'not_found', message: `No matching ${kind} record was found.` });
const MAX_RECORDS = 100;
const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const linkedId = (req) => id(req.user?.trainer || (fullAccess(req) ? req.user?.assistantTrainer : null));
const management = (req) => !req.impersonator && isAuthorizedRole(req.user?.role, MANAGEMENT_ROLES);
const fullAccess = (req) => !req.impersonator && FULL_ACCESS_ROLES.includes(req.user?.role);
const observationAccess = (req) => !req.impersonator
  && (hasFullObservationAccess(req.user) || hasEvaluatorObservationAccess(req.user));

const definitions = [
  ['submit_my_topic_tracker', 'Fill my own topic tracker only when I explicitly ask to log a completed class and supply topic, slot/timing and present count. Copy topic verbatim, never expand partial names. date=YYYY-MM-DD (today if omitted); slot=slot1, slot 2, S3, 09:00 or 9:00 am-11:00 am; present=whole-number string. Ambiguities return confirmation choices. Only saved=true means saved.', ['date', 'slot', 'topic', 'present'], ['slot', 'topic', 'present']],
  ['get_mark_entry_status', 'Read monthly student mark-entry completion by authorized class and subject, including classes with NO reports. Use for pending marks, never topic tracker. Call separately per month.', ['month', 'department', 'section', 'semester', 'subjectCode', 'entryStatus'], ['month']],
  ['get_class_students', 'Read authorized class student names, roll numbers and monthly marks for one subject. No contact details.', ['month', 'department', 'section', 'semester', 'subjectCode'], ['month', 'department', 'section', 'semester', 'subjectCode']],
  ['get_observations', 'Read recorded demo/class observation counts and ratings out of 5, grouped by PLP 21–20 cycle. Omit cycle for all recorded history. Counts are saved observation records, not proof of every demo conducted. This does not return overall PLP scores.', ['trainerName', 'employeeId', 'type', 'cycle']],
  ['get_my_timetable', 'Read my workload for a date or inclusive range. For this week use period=this_week; returns backend total and daily breakdown.', ['date', 'from', 'to', 'period', 'semester']],
  ['get_trainer_timetable', 'Read an authorized trainer timetable for a date or period. For this week use period=this_week. Never guess a trainer.', ['trainerName', 'employeeId', 'date', 'from', 'to', 'period', 'semester']],
  ['get_trainer_hours', 'Explain official hours for a date or inclusive range, including cancellations and holidays. For this week use period=this_week; totalHours covers the WHOLE returned period. Omit trainer identifiers for myself.', ['trainerName', 'employeeId', 'date', 'from', 'to', 'period', 'semester']],
  ['get_trainer_availability', 'Read scheduled free intervals and hour-by-hour available trainers on ANY IST date, including future dates. Includes leave, replacements, holidays and cancellations. Without trainer identifiers returns all permitted active roster trainers; otherwise one authorized trainer. Available means free for the entire time window, not physically present.', ['date', 'trainerName', 'employeeId', 'startTime', 'endTime'], ['date']],
  ['get_live_venues', 'Read today\'s scheduled trainer occupancy at the current IST time or HH:mm.', ['time']],
  ['get_leaves', 'Read only permitted leave records overlapping an inclusive date range.', ['from', 'to', 'status']],
  ['get_replacements', 'Read permitted class replacement coverage for one date; omit trainer identifiers for myself.', ['date', 'trainerName', 'employeeId']],
  ['get_special_classes', 'Read special classes overlapping a period. Requires management access.', ['from', 'to']],
  ['get_class_student_count', 'Read the active student count for a permitted class. Returns no student records.', ['department', 'section', 'semester'], ['department', 'section', 'semester']],
  ['get_topic_tracker', 'Read authorized topic-tracker sessions over a date or inclusive range, with class coverage summaries. Includes student attendance, covered topics, observations, challenges and closure status.', ['date', 'from', 'to', 'period', 'trainerName', 'employeeId', 'department', 'section', 'semester', 'subjectCode', 'trackerStatus']],
  ['get_topic_tracker_pending', 'Read the authorized backlog of topic-tracker entries awaiting closure, including missing entries. With no dates checks the entire tracked backlog through today. Optional from/to bounds the period.', ['from', 'to', 'subjectCode']],
  ['get_attendance_summary', 'Read authorized trainer attendance grid records and exact counts by attendance type for a date or period. Management can query all roster trainers or one by name/employeeId. Does not expose raw messages or private punch logs. Future records are listed but excluded from totals.', ['date', 'from', 'to', 'period', 'semester', 'trainerName', 'employeeId', 'attendanceType', 'rrdOnly']],
  ['get_my_attendance', 'Read only my attendance and sanitized punch records over an inclusive period.', ['date', 'from', 'to', 'period', 'semester']],
];

export const getAiToolDeclarations = (req) => definitions
  .filter(([name]) => name !== 'submit_my_topic_tracker' || canWriteAiTopicTracker(req))
  .filter(([name]) => name !== 'get_observations' || observationAccess(req))
  .filter(([name]) => !['get_trainer_timetable', 'get_special_classes', 'get_replacements'].includes(name) || management(req))
  .filter(([name]) => name !== 'get_topic_tracker_pending' || fullAccess(req) || isSubjectCoordinator(req.user))
  .filter(([name]) => name !== 'get_attendance_summary' || fullAccess(req))
  .map(([name, description, fields, required = []]) => ({
    name, description,
    parameters: { type: 'OBJECT', properties: Object.fromEntries(fields.map((field) => [field, {
      type: 'STRING', description: field === 'period' ? 'today, this_week, last_week (Monday-Sunday IST), or month_to_date (first day of current month through today). Do not combine with date/from/to.'
        : ['date', 'from', 'to'].includes(field) ? 'IST calendar date YYYY-MM-DD. Use date for one day OR from/to for an inclusive range, not both.' : field,
      ...(field === 'period' ? { enum: ['today', 'this_week', 'last_week', 'month_to_date'] } : {}),
    }])), required },
  }));

export const validateToolArguments = (name, args = {}, now = new Date()) => {
  const definition = definitions.find(([tool]) => tool === name);
  if (!definition || !args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Invalid tool arguments');
  const [, , fields, required = []] = definition;
  const cleaned = {};
  for (const [key, value] of Object.entries(args)) {
    if (!fields.includes(key) || typeof value !== 'string' || value.length > (key === 'topic' ? 500 : 120) || !value.trim()) throw new Error('Invalid tool arguments');
    cleaned[key] = value.trim();
    if (['date', 'from', 'to'].includes(key) && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !toAttendanceDateKey(value))) throw new Error('Invalid date');
  }
  if (required.some((key) => !cleaned[key])) throw new Error('Missing tool arguments');
  if (cleaned.type && !['demo', 'class'].includes(cleaned.type)) throw new Error('Invalid observation type');
  if (cleaned.cycle && !/^\d{4}-(0[1-9]|1[0-2])$/.test(cleaned.cycle)) throw new Error('Invalid cycle');
  if (name === 'get_trainer_availability') {
    for (const field of ['startTime', 'endTime']) {
      if (cleaned[field] && !/^([01]\d|2[0-3]):[0-5]\d$/.test(cleaned[field])) throw new Error('Invalid time');
    }
    cleaned.startTime ||= WORK_DAY_START;
    cleaned.endTime ||= WORK_DAY_END;
    if (cleaned.startTime < WORK_DAY_START || cleaned.endTime > WORK_DAY_END || cleaned.endTime <= cleaned.startTime) throw new Error('Use an interval within working hours');
  }
  if (cleaned.time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(cleaned.time)) throw new Error('Invalid time');
  if (cleaned.semester && !/^(I|II|III|IV|V|VI|VII|VIII)$/.test(cleaned.semester)) throw new Error('Invalid semester');
  if (cleaned.rrdOnly && !['true', 'false'].includes(cleaned.rrdOnly)) throw new Error('Invalid RRD filter');
  if (cleaned.trackerStatus && !['pending', 'closed'].includes(cleaned.trackerStatus)) throw new Error('Invalid tracker status');
  if (cleaned.attendanceType && !Object.values(TRAINER_ATTENDANCE_TYPES).includes(cleaned.attendanceType)) throw new Error('Invalid attendance type');
  if (cleaned.status && !['pending', 'approved', 'rejected', 'cancelled'].includes(cleaned.status)) throw new Error('Invalid status');
  const today = getIstNowParts(now).dateKey;
  if (cleaned.month && (!/^\d{4}-(0[1-9]|1[0-2])$/.test(cleaned.month) || cleaned.month < '2026-08' || cleaned.month > today.slice(0, 7))) throw new Error('Invalid report month');
  if (cleaned.entryStatus && !['completely_pending', 'partially_pending', 'complete', 'no_students'].includes(cleaned.entryStatus)) throw new Error('Invalid mark entry status');
  const hoursTool = ['get_my_timetable', 'get_trainer_timetable', 'get_trainer_hours', 'get_my_attendance', 'get_topic_tracker', 'get_attendance_summary'].includes(name);
  if (cleaned.period) {
    if (!['today', 'this_week', 'last_week', 'month_to_date'].includes(cleaned.period) || cleaned.date || cleaned.from || cleaned.to) throw new Error('Use one period or date range');
    if (cleaned.period === 'today') cleaned.date = today;
    else if (cleaned.period === 'month_to_date') { cleaned.from = `${today.slice(0, 7)}-01`; cleaned.to = today; }
    else {
      const anchor = normalizeAttendanceDate(today);
      if (cleaned.period === 'last_week') anchor.setUTCDate(anchor.getUTCDate() - 7);
      const week = getWeekRangeForDate(anchor);
      cleaned.from = toAttendanceDateKey(week.start);
      cleaned.to = toAttendanceDateKey(week.end);
    }
  }
  if (hoursTool && cleaned.date && (cleaned.from || cleaned.to)) throw new Error('Use date or range, not both');
  if (fields.includes('date') && (!hoursTool || (!cleaned.from && !cleaned.to))) cleaned.date ||= today;
  if (['get_my_attendance', 'get_attendance_summary'].includes(name) && cleaned.date) { cleaned.from = cleaned.date; cleaned.to = cleaned.date; }
  if (['get_my_attendance', 'get_attendance_summary'].includes(name) && !cleaned.from && !cleaned.to) { cleaned.from = today; cleaned.to = today; }
  if (fields.includes('from') && (name !== 'get_topic_tracker_pending' || cleaned.from || cleaned.to) && (!hoursTool || cleaned.from || cleaned.to)) {
    cleaned.from ||= cleaned.to || today;
    cleaned.to ||= cleaned.from;
    const days = (new Date(cleaned.to) - new Date(cleaned.from)) / 86400000;
    if (days < 0 || days > 30) throw new Error('Use an inclusive date range of at most 31 days');
  }
  return cleaned;
};

// Invoke only explicitly selected read controllers in-process, retaining req.user/impersonator.
// This adapter never passes frontend/model query objects or invokes routes over HTTP.
export const readController = async (controller, req, query = {}) => {
  let status = 200;
  let payload;
  await controller({ user: req.user, impersonator: req.impersonator, query, params: {} }, {
    status(code) { status = code; return this; },
    json(data) { payload = data; return this; },
  });
  if (status >= 400) return { error: status === 403 ? 'forbidden' : 'unavailable', message: 'The requested live data could not be retrieved.' };
  return payload;
};

const allowedTrainer = async (req, trainerId) => linkedId(req) === id(trainerId)
  || fullAccess(req)
  || (management(req) && isSubjectCoordinator(req.user) && await coordinatorCanAccessTrainer(req.user, trainerId));

export const resolveAiTrainer = async (req, args, deps = {}) => {
  const find = deps.findTrainers || (async (filter) => Trainer.find(excludeArchivedExternalTrainers(filter))
    .select('name employeeId scheduleTrainerCodes joiningDate').limit(11).lean());
  if (!args.employeeId && !args.trainerName) {
    if (!linkedId(req)) return management(req) ? {
      error: 'trainer_required',
      message: 'This management account has no linked trainer profile. You can still view authorized trainers. Ask which trainer name or employee ID to use, then call the trainer timetable or hours tool for the requested period. Do not assume a trainer or report zero hours.',
    } : notFound('linked trainer');
    const matches = await find({ _id: linkedId(req) });
    return matches[0] || notFound('trainer');
  }
  if (!management(req)) return denied();
  const filter = args.employeeId ? { employeeId: args.employeeId }
    : { name: { $regex: escapeRegex(args.trainerName), $options: 'i' } };
  const candidates = await find(filter);
  const permitted = [];
  for (const trainer of candidates) {
    if (await (deps.canAccessTrainer || allowedTrainer)(req, trainer._id)) permitted.push(trainer);
  }
  if (!permitted.length) return notFound('trainer');
  if (permitted.length > 1) return { error: 'ambiguous', message: 'Choose a trainer by employee ID.', candidates: permitted.slice(0, 10).map(trainerInfo) };
  if (args.employeeId && args.trainerName && permitted[0].name.toLowerCase() !== args.trainerName.toLowerCase()) return notFound('trainer');
  return permitted[0];
};

const compactSchedule = (schedule, subjects = new Map(), venues = new Map(), trainers = new Map()) => ({
  ...(schedule.date ? { date: schedule.date } : {}),
  ...(schedule.holidayName ? { holidayName: schedule.holidayName } : {}),
  day: schedule.day, startTime: schedule.startTime, endTime: schedule.endTime,
  department: schedule.department || '', section: schedule.section || '', semester: schedule.semester || '',
  subject: subjects.get(id(schedule.subject)) || schedule.subject?.name || schedule.subjectCode || '',
  subjectCode: schedule.subjectCode || '', venue: venues.get(id(schedule.venue)) || schedule.venue?.name || '',
  slot: schedule.slot || '', isSpecial: Boolean(schedule.isSpecial),
  specialType: schedule.specialType || '', specialReason: schedule.specialReason || '',
  includeInRtet: schedule.includeInRtet !== false,
  replacementFor: trainers.get(schedule.replacementForTrainerId) || schedule.replacementFor?.trainerName || null,
  replacement: schedule.replacement ? (schedule.replacement.isExternal
    ? { name: schedule.replacement.externalTrainerName, isExternal: true }
    : trainers.get(schedule.replacement.trainerId) || null) : null,
  kind: schedule.exclusion || (schedule.isReplacementAssignment ? 'replacement_assignment' : schedule.isSpecial ? 'special_class' : 'regular_class'),
});

const timetable = async (req, args, deps) => {
  const trainer = await resolveAiTrainer(req, args, deps);
  if (trainer.error) return trainer;
  const compute = deps.computeHours || computeClassHandlingHoursBatch;
  const from = args.from || args.date;
  const to = args.to || args.date;
  const dates = getAttendanceCalendarDates(from, to);
  const computed = await compute([trainer._id], dates, args.semester || null, [trainer], { includeDetails: true });
  const days = dates.map((day) => {
    const date = toAttendanceDateKey(day);
    const details = computed.get(`${id(trainer)}|${date}`);
    if (!details || !Number.isFinite(details.totalHours)) throw new Error('Incomplete hours calculation');
    return { date, ...details };
  });
  const details = {
    totalHours: Math.round(days.reduce((sum, day) => sum + day.totalHours, 0) * 10) / 10,
    schedules: days.flatMap((day) => day.schedules.map((schedule) => ({ ...schedule, date: day.date }))),
    excludedSchedules: days.flatMap((day) => day.excludedSchedules.map((schedule) => ({ ...schedule, date: day.date }))),
  };
  const records = [...details.schedules, ...details.excludedSchedules];
  const holidayNames = records.some((s) => s.exclusion === 'official_holiday')
    ? (deps.holidayNames || await loadOfficialHolidayMap(normalizeAttendanceDate(from), normalizeAttendanceDate(to))) : new Map();
  details.excludedSchedules = details.excludedSchedules.map((s) => ({ ...s, holidayName: holidayNames.get(s.date) || '' }));
  const subjects = deps.subjectNames || new Map((await Subject.find({ _id: { $in: [...new Set(records.map((s) => id(s.subject)).filter(Boolean))] } }).select('name').lean()).map((s) => [id(s), s.name]));
  const venues = deps.venueNames || new Map((await Venue.find({ _id: { $in: [...new Set(records.map((s) => id(s.venue)).filter(Boolean))] } }).select('name').lean()).map((v) => [id(v), v.name]));
  const replacementIds = [...new Set(records.flatMap((s) => [s.replacementForTrainerId, s.replacement?.trainerId]).filter(Boolean))];
  const trainers = deps.trainerNames || new Map((await Trainer.find({ _id: { $in: replacementIds } }).select('name employeeId').lean()).map((t) => [id(t), trainerInfo(t)]));
  return { ...(from === to ? { date: from } : {}), from, to, trainer: trainerInfo(trainer), totalHours: details.totalHours,
    days: days.map((day) => ({ date: day.date, totalHours: day.totalHours, ...(holidayNames.has(day.date) ? { holidayName: holidayNames.get(day.date) } : {}) })),
    calculation: 'TOMS attendance class-handling calculation; this is not an RTET total or proof of attendance.',
    schedules: details.schedules.slice(0, MAX_RECORDS).map((s) => compactSchedule(s, subjects, venues, trainers)),
    excludedSchedules: details.excludedSchedules.slice(0, MAX_RECORDS).map((s) => compactSchedule(s, subjects, venues, trainers)),
    truncated: details.schedules.length > MAX_RECORDS || details.excludedSchedules.length > MAX_RECORDS,
  };
};

const leaves = async (req, args, read) => {
  if (!fullAccess(req) && !linkedId(req)) return denied();
  const payload = await read(getLeaves, req, { status: args.status, page: '1', limit: '50' });
  if (payload.error) return payload;
  return { from: args.from, to: args.to,
    leaves: payload.leaves.filter((leave) => toAttendanceDateKey(leave.startDate) <= args.to && toAttendanceDateKey(leave.endDate) >= args.from)
      .map((leave) => ({ trainer: trainerInfo(leave.trainer), from: toAttendanceDateKey(leave.startDate), to: toAttendanceDateKey(leave.endDate), status: leave.status,
        scope: leave.scope, replacementNeeded: leave.replacementNeeded })),
    truncated: payload.pagination.total > 50,
    ...(payload.pagination.total > 50 ? { notice: 'Only the latest 50 authorized leaves were searched; this is not a complete period total.' } : {}),
  };
};

const replacements = async (req, args, deps) => {
  let trainer;
  if (args.trainerName || args.employeeId || !fullAccess(req)) {
    trainer = await resolveAiTrainer(req, args, deps);
    if (trainer.error) return trainer;
  }
  const filter = { status: 'approved', ...getLeaveOverlapFilter(args.date) };
  if (trainer) filter.$or = [{ trainer: trainer._id }, { 'replacements.replacementTrainer': trainer._id }];
  const docs = await Leave.find(filter).select('trainer startDate endDate replacements affectedSchedules')
    .populate('trainer', 'name employeeId').populate('replacements.replacementTrainer', 'name employeeId')
    .populate({ path: 'affectedSchedules', populate: [{ path: 'subject', select: 'name' }, { path: 'venue', select: 'name' }] })
    .limit(MAX_RECORDS + 1).lean();
  await applyOwnershipFloorsToLeaves(docs);
  const { cancellationMap, holidayDateKeys } = await getLeaveClassExclusionsForRange(args.date, args.date);
  const rows = [];
  for (const leave of docs.slice(0, MAX_RECORDS)) {
    const active = await filterSchedulesActiveOnDate((leave.affectedSchedules || []).filter((s) => s && getUncancelledScheduleDateKeys(leave, s, cancellationMap, holidayDateKeys).includes(args.date)), args.date);
    for (const entry of dedupeReplacementsBySchedule(leave.replacements || [])) {
      if (trainer && id(leave.trainer) !== id(trainer) && id(entry.replacementTrainer) !== id(trainer)) continue;
      const schedule = active.find((s) => id(s) === id(entry.schedule));
      if (!schedule) continue;
      rows.push({ date: args.date, originalTrainer: trainerInfo(leave.trainer),
        replacementTrainer: entry.isExternal ? { name: entry.externalTrainerName || '', isExternal: true } : trainerInfo(entry.replacementTrainer),
        schedule: compactSchedule(schedule) });
    }
  }
  return { date: args.date, replacements: rows.slice(0, MAX_RECORDS), truncated: docs.length > MAX_RECORDS || rows.length > MAX_RECORDS };
};

const specialClasses = async (req, args, read) => {
  if (!management(req)) return denied();
  const payload = await read(getSpecialClasses, req, { from: args.from });
  if (payload.error) return payload;
  const records = payload.specialClasses.filter((s) => s.startDate <= args.to && s.endDate >= args.from);
  const [subjects, venues] = await Promise.all([
    Subject.find({ _id: { $in: records.map((s) => s.subjectId).filter(Boolean) } }).select('name').lean(),
    Venue.find({ _id: { $in: records.map((s) => s.venueId).filter(Boolean) } }).select('name').lean(),
  ]);
  const subjectNames = new Map(subjects.map((s) => [id(s), s.name]));
  const venueNames = new Map(venues.map((v) => [id(v), v.name]));
  return { from: args.from, to: args.to, specialClasses: records.slice(0, MAX_RECORDS).map((s) => ({
    trainer: s.trainerName, from: s.startDate, to: s.endDate, days: s.days,
    department: s.department, section: s.section, semester: s.semester,
    subject: subjectNames.get(s.subjectId) || s.subjectCode, subjectCode: s.subjectCode,
    venue: venueNames.get(s.venueId) || '', startTime: s.startTime, endTime: s.endTime,
    specialType: s.specialType, specialReason: s.reason, includeInRtet: s.includeInRtet,
  })), truncated: records.length > MAX_RECORDS || payload.specialClasses.length >= 500 };
};

const classCount = async (req, args, read) => {
  if (!fullAccess(req) && !isSubjectCoordinator(req.user) && !linkedId(req)) return denied();
  const payload = await read(getClasses, req, { semester: args.semester, status: 'active' });
  if (payload.error) return payload;
  const matches = payload.filter((cls) => cls.department.toLowerCase() === args.department.toLowerCase() && cls.section.toLowerCase() === args.section.toLowerCase());
  if (!matches.length) return notFound('authorized class');
  if (matches.length > 1) return { error: 'ambiguous', message: 'Multiple active classes match. Ask management to disambiguate the class.' };
  const cls = matches[0];
  return { department: cls.department, section: cls.section, semester: cls.currentSemester, activeStudentCount: cls.studentCount };
};

const topicTracker = async (req, args, read, deps) => {
  if (!fullAccess(req) && !linkedId(req) && !isSubjectCoordinator(req.user)) return denied();
  let trainerId;
  if (args.trainerName || args.employeeId) {
    const trainer = await resolveAiTrainer(req, args, deps);
    if (trainer.error) return trainer;
    trainerId = id(trainer);
  } else if (!management(req)) trainerId = linkedId(req);
  const sessionDates = args.from ? getAttendanceCalendarDates(normalizeAttendanceDate(args.from), normalizeAttendanceDate(args.to)).map(toAttendanceDateKey) : [args.date];
  const collected = [];
  for (const date of sessionDates) {
    const payload = await read(getTopicTrackerSessions, req, { date, trainerId });
    if (payload.error) return payload;
    collected.push(...payload.sessions.map(session => ({ ...session, date })));
  }
  // Resolve class filters against the same class-access controller, without exposing students.
  let allowedLabels;
  if (args.department || args.section || args.semester) {
    const classes = await read(getClasses, req, { semester: args.semester });
    if (classes.error) return classes;
    const matching = classes.filter((c) => (!args.department || c.department === args.department) && (!args.section || c.section === args.section));
    if (!matching.length) return notFound('authorized class');
    allowedLabels = matching.map((c) => `${c.department}, ${c.py ? `PY ${c.py} ` : ''}Sem ${c.currentSemester} - ${c.section}`);
  }
  const sessions = collected.filter((s) => (!args.trackerStatus || s.trackerStatus === args.trackerStatus) && (!args.subjectCode || s.subjectCode === args.subjectCode) && (!allowedLabels || allowedLabels.includes(s.branchYearSection)));
  const summary = await read(getTopicTrackerClassSummary, req, {});
  return { date: args.date, from: sessionDates[0], to: sessionDates.at(-1), totalSessions: sessions.length,
    closedSessions: sessions.filter(s => s.trackerStatus === 'closed').length, pendingSessions: sessions.filter(s => s.trackerStatus !== 'closed').length, sessions: sessions.slice(0, MAX_RECORDS).map((s) => ({
    date: s.date, trainer: s.trainerName, originalTrainer: s.originalTrainerName, replacementTrainer: s.replacementTrainerName,
    class: s.branchYearSection, subject: s.courseName, subjectCode: s.subjectCode, venue: s.roomNo,
    startTime: s.sessionStartTime, endTime: s.sessionEndTime, durationHours: s.durationHrs,
    sessionStatus: s.sessionStatus, trackerStatus: s.trackerStatus, topicsCovered: s.topicModulesCovered, allottedStudents: s.allottedStudents, presentStudents: s.noPresent, attendancePercent: s.attendancePercent, observations: s.keyObservationsFeedback, challenges: s.challengesFaced, closedAt: s.closedAt,
  })), summary: summary.error ? { error: summary.error } : summary.subjects.filter((s) => !args.subjectCode || s.subjectCode === args.subjectCode)
    .slice(0, 20).map((s) => ({ subject: s.subjectName, subjectCode: s.subjectCode,
      classes: s.classes.filter((c) => (!trainerId || c.trainerId === trainerId) && (!allowedLabels || allowedLabels.includes(c.branchYearSection))).slice(0, 30)
        .map((c) => ({ trainer: c.trainerName, class: c.branchYearSection, coveragePercent: c.coveragePercent, remainingTrainingHours: c.remainingTrainingHours, closedSlots: c.closedSlots })) })),
    truncated: sessions.length > MAX_RECORDS || (!summary.error && (summary.subjects.length > 20 || summary.subjects.some((s) => s.classes.length > 30))),
  };
};

const pendingTopics = async (req, args, read) => {
  const payload = await read(getTopicTrackerPendingBacklog, req, { from: args.from, until: args.to });
  if (payload.error) return payload;
  const items = (payload.items || []).filter(item => !args.subjectCode || item.subjectCode === args.subjectCode);
  const byTrainer = new Map();
  for (const item of items) byTrainer.set(item.trainerName, (byTrainer.get(item.trainerName) || 0) + 1);
  return { from: payload.from, to: payload.until, totalPending: items.length,
    byTrainer: [...byTrainer].map(([trainer, pendingEntries]) => ({ trainer, pendingEntries })),
    entries: items.slice(0, MAX_RECORDS).map(item => ({ date: item.date, trainer: item.trainerName,
      class: item.branchYearSection, subject: item.courseName, subjectCode: item.subjectCode,
      startTime: item.sessionStartTime, endTime: item.sessionEndTime, trackerStatus: item.trackerStatus,
      entryExists: Boolean(item.entryId), actionNeeded: item.entryId ? 'Review and close the pending entry' : 'Fill in and close the missing entry' })),
    truncated: items.length > MAX_RECORDS };
};

const attendance = async (req, args, read, deps) => {
  if (!linkedId(req)) return notFound('linked trainer');
  // Even management accounts with linked trainers get only their own private attendance.
  const ownReq = { user: { role: ROLES.TRAINER, trainer: linkedId(req), _id: req.user._id }, impersonator: req.impersonator };
  const months = [...new Set(getAttendanceCalendarDates(normalizeAttendanceDate(args.from), normalizeAttendanceDate(args.to))
    .map(date => toAttendanceDateKey(date).slice(0, 7)))];
  const records = [];
  for (const month of months) {
    const grid = await (deps.attendanceGrid || buildTrainerAttendanceGridPayload)({ month, semester: args.semester || 'III', user: ownReq.user });
    const ownRow = grid.rows.find((row) => id(row.trainer) === linkedId(req));
    if (!ownRow) continue;
    for (const [date, cell] of Object.entries(ownRow.days)) {
      if (date < args.from || date > args.to) continue;
      records.push({ date, attendanceType: cell.attendanceType, oifNumber: cell.oifNumber, classHandlingHours: cell.classHandlingHours,
        mockPrepHours: cell.mockPrepHours, isReplacementRequired: Boolean(cell.isReplacementRequired), isOnLeave: cell.isOnLeave, isFuture: cell.isFuture, punchInAt: cell.punchInAt, punchOutAt: cell.punchOutAt });
    }
  }
  const punches = await read(getTrainerPunchInLogs, ownReq, { from: args.from, to: args.to, page: '1', limit: '50' });
  return { from: args.from, to: args.to, attendanceSemester: args.semester || 'III', records,
    punches: punches.error ? { error: punches.error } : punches.logs.map((log) => ({ date: log.date, punchInAt: log.punchInAt, source: log.punchInSource })),
    truncated: !punches.error && punches.pagination.total > 50 };
};

const attendanceSummary = async (req, args, deps) => {
  if (!fullAccess(req)) return denied();
  let trainerId;
  if (args.trainerName || args.employeeId) {
    const trainer = await resolveAiTrainer(req, args, deps);
    if (trainer.error) return trainer;
    trainerId = id(trainer);
  }
  const months = [...new Set(getAttendanceCalendarDates(normalizeAttendanceDate(args.from), normalizeAttendanceDate(args.to))
    .map(date => toAttendanceDateKey(date).slice(0, 7)))];
  const records = []; const summaries = new Map(); const countsByType = {}; let replacementRequiredDays = 0;
  for (const month of months) {
    const grid = await (deps.attendanceGrid || buildTrainerAttendanceGridPayload)({ month, semester: args.semester || 'III', user: req.user });
    for (const row of grid.rows) {
      if (trainerId && id(row.trainer) !== trainerId) continue;
      for (const [date, cell] of Object.entries(row.days)) {
        if (date < args.from || date > args.to || (args.attendanceType && cell.attendanceType !== args.attendanceType) || (args.rrdOnly === 'true' && (!cell.isReplacementRequired || cell.isFuture))) continue;
        const trainer = trainerInfo(row.trainer);
        records.push({date, trainer, attendanceType: cell.attendanceType, oifNumber: cell.oifNumber,
          isOnLeave: cell.isOnLeave, isFuture: cell.isFuture, isReplacementRequired: Boolean(cell.isReplacementRequired), classHandlingHours: cell.classHandlingHours, mockPrepHours: cell.mockPrepHours});
        if (cell.isFuture) continue;
        if (cell.isReplacementRequired) replacementRequiredDays++;
        const type = cell.attendanceType || 'unrecorded';
        countsByType[type] = (countsByType[type] || 0) + 1;
        if (!summaries.has(id(row.trainer))) summaries.set(id(row.trainer), {trainer, countsByType: {}, replacementRequiredDays: 0});
        const summary = summaries.get(id(row.trainer));
        if (cell.isReplacementRequired) summary.replacementRequiredDays++;
        summary.countsByType[type] = (summary.countsByType[type] || 0) + 1;
      }
    }
  }
  return {from: args.from, to: args.to, semester: args.semester || 'III', countsByType, replacementRequiredDays,
    totalMatchingRecords: records.length, futureRecords: records.filter(record => record.isFuture).length,
    trainers: [...summaries.values()].slice(0, MAX_RECORDS), records: records.slice(0, MAX_RECORDS),
    truncated: records.length > MAX_RECORDS || summaries.size > MAX_RECORDS,
    note: 'Counts describe attendance grid categories, not verified physical presence or absence. Future records are excluded from counts.'};
};

const trainerAvailability = async (req, args, deps) => {
  let trainerIds;
  if (args.trainerName || args.employeeId || !management(req)) {
    const trainer = await resolveAiTrainer(req, args, deps);
    if (trainer.error) return trainer;
    trainerIds = [id(trainer)];
  } else {
    let scope = {};
    if (!fullAccess(req)) {
      scope = await buildTrainerFilterForCoordinatorSubjects(getCoordinatorSubjectIds(req.user));
    }
    scope = await mergeRosterFilter(scope, { rosterOnly: true });
    const trainers = await (deps.availabilityRoster || (async (filter) => Trainer.find(filter).select('_id').lean()))(scope);
    trainerIds = trainers.map(id);
  }
  const result = trainerIds.length ? await (deps.availability || buildTrainerAvailabilityForRange)({
    // Calendar strings preserve the requested date in both IST and UTC deployments.
    startDate: args.date, endDate: args.date, trainerIds,
    slotStart: args.startTime, slotEnd: args.endTime,
  }) : { trainers: [] };
  const permittedIds = new Set(trainerIds);
  return buildHourlyTrainerAvailability({ trainers: (result.trainers || []).filter((trainer) => permittedIds.has(id(trainer))) }, args, MAX_RECORDS);
};

const observations = async (req, args, deps) => {
  if (!observationAccess(req)) return denied();
  const scope = hasFullObservationAccess(req.user) ? null
    : await (deps.observationTrainerFilter || buildTrainerFilterForEvaluator)(req.user);
  const find = deps.findObservationTrainers || (async (filter) => Trainer.find(filter)
    .select('name employeeId').limit(11).lean());
  if (!args.trainerName && !args.employeeId) return { error: 'trainer_required', message: 'Ask for a trainer name or employee ID.' };
  const identity = args.employeeId ? { employeeId: args.employeeId }
    : { name: { $regex: escapeRegex(args.trainerName), $options: 'i' } };
  const trainers = await find(scope ? { $and: [identity, scope] } : identity);
  if (!trainers.length) return notFound('authorized trainer');
  if (trainers.length > 1) return { error: 'ambiguous', candidates: trainers.slice(0, 10).map(trainerInfo) };
  const trainer = trainers[0];
  const filter = { trainer: trainer._id, ...(args.type ? { type: args.type } : {}) };
  const load = deps.loadObservations || (async (query) => TrainerObservation.find(query)
    .select('monthKey type rating observationDate observationTime subjectCode').lean());
  const today = getIstNowParts(deps.now || new Date()).dateKey;
  const records = (await load(filter)).filter((row) => !row.observationDate || row.observationDate <= today);
  const cycles = new Map();
  let demoCount = 0; let classCount = 0;
  for (const row of records) {
    const key = row.observationDate ? cycleKeyForAttendanceDate(row.observationDate) : row.monthKey;
    if (!key || (args.cycle && key !== args.cycle)) continue;
    if (row.type === 'demo') demoCount++;
    else if (row.type === 'class') classCount++;
    if (!cycles.has(key)) {
      const range = getPlpCycleRange(key);
      cycles.set(key, { cycle: key, from: range.startKey, to: range.endKey, observations: [] });
    }
    cycles.get(key).observations.push({ type: row.type, rating: row.rating ?? null,
      date: row.observationDate || null, time: row.observationTime || null, subjectCode: row.subjectCode || '' });
  }
  const allCycles = [...cycles.values()].sort((a, b) => a.cycle.localeCompare(b.cycle));
  return { trainer: trainerInfo(trainer), demoCount, classCount, ratingScale: 5,
    countMeaning: 'Saved observation records only; not a complete count of all demos conducted.',
    cycles: allCycles.slice(-MAX_RECORDS), truncated: allCycles.length > MAX_RECORDS,
    totalCycles: allCycles.length };
};

export const executeAiTool = async (name, rawArgs, req, deps = {}) => {
  if (!req.user || !Object.values(ROLES).includes(req.user.role)) return denied();
  if (!getAiToolDeclarations(req).some((tool) => tool.name === name)) return denied();
  let args;
  try { args = validateToolArguments(name, rawArgs, deps.now); } catch {
    return { error: 'invalid_arguments', message: 'Use valid tool arguments, IST dates, and an inclusive range of at most 31 days.' };
  }
  const read = deps.read || readController;
  try {
    switch (name) {
      case 'submit_my_topic_tracker': return await submitAiTopicTracker(req, args, deps);
      case 'get_mark_entry_status': return await readMarkEntries(req, args, read);
      case 'get_class_students': return await readClassStudents(req, args, read);
      case 'get_observations': return await observations(req, args, deps);
      case 'get_my_timetable': return await timetable(req, args, deps);
      case 'get_trainer_timetable':
      case 'get_trainer_hours': return await timetable(req, args, deps);
      case 'get_leaves': return await leaves(req, args, read);
      case 'get_replacements': return await replacements(req, args, deps);
      case 'get_special_classes': return await specialClasses(req, args, read);
      case 'get_class_student_count': return await classCount(req, args, read);
      case 'get_topic_tracker': return await topicTracker(req, args, read, deps);
      case 'get_topic_tracker_pending': return await pendingTopics(req, args, read);
      case 'get_attendance_summary': return await attendanceSummary(req, args, deps);
      case 'get_my_attendance': return await attendance(req, args, read, deps);
      case 'get_trainer_availability': return await trainerAvailability(req, args, deps);
      case 'get_live_venues': {
        const result = await (deps.liveVenues || buildLiveTrainerVenues)({ time: args.time, now: deps.now || new Date() });
        return { date: result.date, currentTime: result.currentTime, isLive: result.isLive,
          trainers: result.trainers.slice(0, MAX_RECORDS).map((row) => ({ trainer: row.name, employeeId: row.employeeId, status: row.status,
            venue: row.venue?.name || '', location: row.venue?.locationSummary || '',
            schedule: row.schedule ? compactSchedule(row.schedule) : null, replacementFor: row.replacedTrainerName || '' })),
          truncated: result.trainers.length > MAX_RECORDS };
      }
      default: return denied();
    }
  } catch {
    return { error: 'unavailable', message: 'The requested live data could not be retrieved. Do not invent an answer.' };
  }
};
