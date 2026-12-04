import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { buildTopicTrackerSessions } from '../utils/topicTrackerSessions.js';
import { upsertTopicTrackerEntry } from '../controllers/topicTrackerController.js';
import { getIstNowParts } from '../utils/liveTrainerVenues.js';
import { academicCacheKey } from '../utils/academicCacheKey.js';
import { academicTermsEnabled, getAcademicTermContext, runWithAcademicTerm } from '../utils/academicTermContext.js';
import { acquireAcademicLease, releaseAcademicLease } from '../services/academicTermService.js';

const normalize = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const compact = (s) => normalize(s).replaceAll(' ', '');
const denied = () => ({ message: 'Sign in to your own trainer account to fill your topic tracker.', error: 'forbidden' });
export const canWriteAiTopicTracker = (req) => Boolean(req.user?.trainer && req.user?._id
  && !req.impersonator && !req.isDemo && !req.hasDemoToken && req.user.role !== 'demo'
  && !req.user.mustResetPassword && !req.user.requiresPasswordReset && !getAcademicTermContext()?.readOnly
  && (!academicTermsEnabled() || (getAcademicTermContext()?.term?._id
    && String(getAcademicTermContext().term._id) === String(getAcademicTermContext().currentTermId))));

const minutes = (text) => {
  const m = String(text).trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i);
  if (!m) return null;
  let hour = Number(m[1]); const minute = Number(m[2] || 0);
  if (minute > 59 || hour > 23 || (m[3] && (hour < 1 || hour > 12))) return null;
  if (m[3]) hour = hour % 12 + (m[3].toLowerCase() === 'pm' ? 12 : 0);
  return hour * 60 + minute;
};
export const matchesAiSlot = (session, input) => {
  const number = String(input).trim().match(/^(?:slot\s*|s)?([1-9]\d*)$/i);
  if (number) return compact(session.slot) === `s${number[1]}` || compact(session.slot) === `slot${number[1]}`;
  const times = String(input).split(/\s*(?:-|–|—|\bto\b)\s*/i);
  if (times.length > 2) return false;
  const start = minutes(times[0]); const end = times[1] ? minutes(times[1]) : null;
  return start !== null && start === minutes(session.sessionStartTime)
    && (!times[1] || (end !== null && end === minutes(session.sessionEndTime)));
};
export const matchAiTopics = (options, topic) => {
  const text = normalize(topic);
  if (!text) return [];
  if (!options?.length) return [topic.trim()];
  const exact = options.filter((s) => normalize(s) === text);
  return exact.length ? exact : options.filter((s) => normalize(s).includes(text));
};
const snapshot = (s) => createHash('sha256').update(JSON.stringify([
  s.entryId, s.trainerId, s.originalTrainerId, s.replacementTrainerId, s.subjectId,
  s.branchYearSection, s.courseName, s.roomNo, s.slot, s.sessionStartTime, s.sessionEndTime,
  s.allottedStudents, s.topicModulesCovered, s.noPresent, s.trackerStatus, s.sessionStatus,
  s.keyObservationsFeedback, s.challengesFaced,
])).digest('hex');
const secret = (deps) => deps.secret || process.env.JWT_SECRET;
const sign = (data, deps) => {
  if (!secret(deps)) throw new Error('Missing signing key');
  const body = Buffer.from(JSON.stringify(data)).toString('base64url');
  return `${body}.${createHmac('sha256', secret(deps)).update(body).digest('base64url')}`;
};
const verify = (token, deps) => {
  if (typeof token !== 'string' || token.length > 6000 || !secret(deps)) throw new Error('Invalid confirmation');
  const [body, mac, extra] = token.split('.');
  if (!body || !mac || extra) throw new Error('Invalid confirmation');
  const expected = createHmac('sha256', secret(deps)).update(body).digest();
  const actual = Buffer.from(mac, 'base64url');
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) throw new Error('Invalid confirmation');
  return JSON.parse(Buffer.from(body, 'base64url').toString());
};
const sessionsFor = async (req, date, deps) => {
  const trainerId = String(req.user.trainer?._id || req.user.trainer);
  const payload = await (deps.sessions || buildTopicTrackerSessions)({ date, trainerId, user: req.user });
  return (payload.sessions || []).filter((s) => String(s.trainerId) === trainerId);
};
const save = async (req, session, topic, present, deps) => {
  if (academicTermsEnabled() && !deps.withLease) {
    const context = getAcademicTermContext();
    if (!context || Number(req.headers?.['x-academic-revision']) !== context.revision) {
      return { error: 'stale', message: 'The published semester changed. Reload TOMS before saving.' };
    }
    const { lease, state } = await (deps.acquireLease || acquireAcademicLease)(context.revision, { waitMs: 10000 });
    try {
      if (String(state.currentTermId) !== String(context.term._id)) return { error: 'stale', message: 'The published semester changed. Reload TOMS before saving.' };
      return await runWithAcademicTerm({ ...context, lease, isWrite: true }, async () => {
        const current = (await sessionsFor(req, session.date, deps)).find((s) => s.scheduleId === session.scheduleId);
        if (!current || snapshot(current) !== snapshot(session)) return { error: 'changed', message: 'The class or entry changed. Please submit it again.' };
        return save(req, current, topic, present, { ...deps, withLease: true });
      });
    } finally { await (deps.releaseLease || releaseAcademicLease)(lease); }
  }
  if (deps.signal?.aborted) return { error: 'expired', message: 'The request expired. Please try again.' };
  let status = 200; let saved;
  await (deps.write || upsertTopicTrackerEntry)({ ...req, body: {
    scheduleId: session.scheduleId, date: session.date, topicModulesCovered: [topic],
    noPresent: present, allottedStudents: session.allottedStudents,
    sessionStartTime: session.sessionStartTime, sessionEndTime: session.sessionEndTime,
    sessionStatus: 'completed', trackerStatus: 'closed',
  } }, { status(code) { status = code; return this; }, json(value) { saved = value; return this; } });
  if (status >= 400 || !saved?._id) return { error: 'not_saved', message: saved?.message || 'The entry could not be saved. Please check Topic Tracker.' };
  return { saved: true, message: `Saved your topic tracker for ${session.date}, ${session.slot} (${session.sessionStartTime}–${session.sessionEndTime}), ${session.branchYearSection}: ${topic}. Present: ${present}/${session.allottedStudents}. Session completed and tracker closed.`, toolCalls: [] };
};

export const submitAiTopicTracker = async (req, args, deps = {}) => {
  if (!canWriteAiTopicTracker(req)) return denied();
  const userText = String(req.aiUserMessage || '');
  const readQuestion = /^\s*(did|have|has|was|were|is|are|when|what|how|show|list|tell|check|verify|can i)\b/i.test(userText)
    || (userText.includes('?') && !/^\s*(can|could|would|will) you\s+(please\s+)?(fill|log|record|save|submit|update|enter|mark)\b/i.test(userText));
  const explicitIntent = /\b(fill|log|record|save|submit|update|enter|mark|taught|covered|completed)\b/i.test(userText);
  const structuredEntry = /\b(slot\s*\d+|s\d+|\d{1,2}:\d{2})\b/i.test(userText)
    && /\bpresent(?:ees)?\b/i.test(userText) && !/[?]/.test(userText) && !/\b(show|list|what|how|example)\b/i.test(userText);
  if (readQuestion || (!explicitIntent && !structuredEntry) || /\b(don't|do not|don't save|example|hypothetical)\b/i.test(userText)) {
    return { error: 'clarify', message: 'Please explicitly ask me to log your class, with topic, slot or timing, and present count.' };
  }
  const today = getIstNowParts(deps.now || new Date()).dateKey;
  const present = Number(args.present);
  if (!/^\d+$/.test(args.present) || !Number.isSafeInteger(present) || args.date > today) {
    return { error: 'invalid_arguments', message: 'Provide a whole-number present count and a class date no later than today.' };
  }
  // The model must extract the trainer's words, never invent a topic or attendance count.
  const message = normalize(req.aiUserMessage);
  if (!message.includes(normalize(args.topic)) || !compact(req.aiUserMessage).includes(compact(args.slot))
    || !message.split(' ').includes(String(present))) {
    return { error: 'clarify', message: 'Please send the topic, slot or timing, and number of students present together.' };
  }
  const sessions = (await sessionsFor(req, args.date, deps)).filter((s) => matchesAiSlot(s, args.slot)
    && !['cancelled', 'postponed'].includes(s.sessionStatus));
  if (!sessions.length) return { error: 'not_found', message: 'No matching class was found in your timetable. Please check the date and slot or give its exact start time.' };
  const candidates = sessions.flatMap((session) => matchAiTopics(session.topicOptions, args.topic)
    .map((topic) => ({ session, topic }))).filter(({ session }) => present <= session.allottedStudents);
  if (!candidates.length) return { error: 'clarify', message: 'The topic did not match the approved list, or the present count exceeds the class size. Please check the full topic and count in Topic Tracker.' };
  if (candidates.length > 12) return { error: 'clarify', message: 'Several topics match. Please send a longer topic name or the class section.' };
  const candidate = candidates[0];
  if (candidates.length === 1 && normalize(candidate.topic) === normalize(args.topic) && !candidate.session.entryId) {
    return save(req, candidate.session, candidate.topic, present, deps);
  }
  return { message: 'Please confirm the matching class and full topic below before I save. An existing entry will be replaced only after confirmation.',
    topicTrackerChoices: candidates.map(({ session, topic }) => ({
      label: `${session.date} · ${session.slot} ${session.sessionStartTime}–${session.sessionEndTime} · ${session.branchYearSection} · ${topic} · ${present} present`,
      token: sign({ user: String(req.user._id), trainer: String(req.user.trainer?._id || req.user.trainer),
        context: academicCacheKey('ai-topic'), expires: (deps.now || new Date()).getTime() + 10 * 60_000,
        date: args.date, schedule: session.scheduleId, topic, present, snapshot: snapshot(session) }, deps),
    })), toolCalls: [] };
};

export const confirmAiTopicTracker = async (req, token, deps = {}) => {
  if (!canWriteAiTopicTracker(req)) return denied();
  let data;
  try { data = verify(token, deps); } catch { return { error: 'invalid_confirmation', message: 'This confirmation is invalid. Please submit the entry again.' }; }
  if (data.user !== String(req.user._id) || data.trainer !== String(req.user.trainer?._id || req.user.trainer)
    || data.context !== academicCacheKey('ai-topic') || data.expires < (deps.now || new Date()).getTime()) {
    return { error: 'expired', message: 'This confirmation has expired or belongs to another account or semester. Please submit the entry again.' };
  }
  const session = (await sessionsFor(req, data.date, deps)).find((s) => s.scheduleId === data.schedule);
  if (!session || ['cancelled', 'postponed'].includes(session.sessionStatus) || snapshot(session) !== data.snapshot || !matchAiTopics(session.topicOptions, data.topic).includes(data.topic)) {
    return { error: 'changed', message: 'The class or tracker entry changed. Please submit it again to review the latest values.' };
  }
  return save(req, session, data.topic, data.present, deps);
};
