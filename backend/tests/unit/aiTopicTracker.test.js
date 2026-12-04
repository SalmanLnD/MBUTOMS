import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesAiSlot, matchAiTopics, submitAiTopicTracker, confirmAiTopicTracker } from '../../ai/aiTopicTracker.js';
import { chatWithAi } from '../../ai/aiService.js';
import { runWithAcademicTerm, getAcademicTermContext } from '../../utils/academicTermContext.js';

const now = new Date('2026-12-04T10:00:00Z');
const req = { user: { _id: 'user', trainer: 'own', role: 'trainer' }, aiUserMessage: 'Fill tracker slot1 Arrays 40 present' };
const session = { scheduleId: 'schedule', trainerId: 'own', date: '2026-12-04', slot: 'S1',
  subjectId: 'subject', sessionStartTime: '09:00', sessionEndTime: '11:00', allottedStudents: 60,
  branchYearSection: 'CSE A', topicOptions: ['Arrays', 'Arrays and its types', 'Linked Lists'],
  topicModulesCovered: [], noPresent: 0, trackerStatus: 'pending', sessionStatus: '' };
const args = { date: '2026-12-04', slot: 'slot1', topic: 'Arrays', present: '40' };
const fixture = (extra = {}) => {
  const writes = []; let rows = [structuredClone(session)];
  return { writes, setRows: (value) => { rows = value; }, deps: { now, secret: 'test-signing-secret',
    sessions: async () => ({ sessions: rows }),
    write: async (request, res) => { writes.push(request.body); res.json({ _id: 'entry' }); }, ...extra } };
};

test('slot numbers, spellings and timings resolve without guessing overlaps', () => {
  for (const text of ['1', 'slot1', 'slot 1', 'S1', '09:00', '9:00 am', '9 am to 11 am', '09:00–11:00']) assert.equal(matchesAiSlot(session, text), true, text);
  for (const text of ['slot2', '10:00', '9 am-12 pm', '25:00', '9:70', '']) assert.equal(matchesAiSlot(session, text), false, text);
  assert.deepEqual(matchAiTopics(session.topicOptions, 'array'), ['Arrays', 'Arrays and its types']);
  assert.deepEqual(matchAiTopics(session.topicOptions, 'arrays'), ['Arrays']);
});

test('exact topic saves own session with verified class size and confirms result', async () => {
  const f = fixture(); const result = await submitAiTopicTracker(req, args, f.deps);
  assert.equal(result.saved, true); assert.match(result.message, /40\/60/);
  assert.equal(f.writes.length, 1);
  assert.deepEqual(f.writes[0].topicModulesCovered, ['Arrays']);
  assert.equal(f.writes[0].trackerStatus, 'closed');
  assert.equal(f.writes[0].sessionStatus, 'completed');
});

test('partial topics require a signed choice; confirmation rechecks live context', async () => {
  const f = fixture();
  const result = await submitAiTopicTracker({ ...req, aiUserMessage: 'Log slot1 array 40 present' }, { ...args, topic: 'array' }, f.deps);
  assert.equal(f.writes.length, 0); assert.equal(result.topicTrackerChoices.length, 2);
  const token = result.topicTrackerChoices[1].token;
  assert.equal((await confirmAiTopicTracker(req, token + 'x', f.deps)).error, 'invalid_confirmation');
  assert.equal((await confirmAiTopicTracker({ ...req, user: { ...req.user, _id: 'other' } }, token, f.deps)).error, 'expired');
  assert.equal((await confirmAiTopicTracker(req, token, { ...f.deps, now: new Date(now.getTime() + 660000) })).error, 'expired');
  assert.equal((await confirmAiTopicTracker(req, token, f.deps)).saved, true);
  assert.deepEqual(f.writes[0].topicModulesCovered, ['Arrays and its types']);
  f.setRows([{ ...session, noPresent: 41 }]);
  assert.equal((await confirmAiTopicTracker(req, token, f.deps)).error, 'changed');
  f.setRows([{ ...session, branchYearSection: 'CSE B' }]);
  assert.equal((await confirmAiTopicTracker(req, token, f.deps)).error, 'changed');
  assert.equal(f.writes.length, 1);
});

test('same slot in multiple classes and existing entries require review', async () => {
  const f = fixture(); f.setRows([session, { ...session, scheduleId: 'second', branchYearSection: 'CSE B' }]);
  assert.equal((await submitAiTopicTracker(req, args, f.deps)).topicTrackerChoices.length, 2);
  f.setRows([{ ...session, entryId: 'existing', trackerStatus: 'closed' }]);
  assert.equal((await submitAiTopicTracker(req, args, f.deps)).topicTrackerChoices.length, 1);
  assert.equal(f.writes.length, 0);
});

test('demo, impersonated, unlinked and unrelated sessions cannot write', async () => {
  for (const change of [{ isDemo: true }, { hasDemoToken: true }, { impersonator: {} }, { user: { ...req.user, trainer: null } }]) {
    const f = fixture(); assert.equal((await submitAiTopicTracker({ ...req, ...change }, args, f.deps)).error, 'forbidden');
    assert.equal(f.writes.length, 0);
  }
  const f = fixture(); f.setRows([{ ...session, trainerId: 'another' }]);
  assert.equal((await submitAiTopicTracker(req, args, f.deps)).error, 'not_found');
  assert.equal(f.writes.length, 0);
});

test('invalid counts, future dates, invented topics and cancelled classes do not save', async () => {
  const f = fixture();
  for (const change of [{ present: '-1' }, { present: '1.5' }, { present: '61' }, { date: '2026-12-05' }, { topic: 'Linked Lists' }]) {
    assert.ok((await submitAiTopicTracker(req, { ...args, ...change }, f.deps)).error);
  }
  f.setRows([{ ...session, sessionStatus: 'cancelled' }]);
  assert.equal((await submitAiTopicTracker(req, args, f.deps)).error, 'not_found');
  assert.equal(f.writes.length, 0);
});

test('controller failures never claim a successful save', async () => {
  const f = fixture({ write: async (request, res) => res.status(403).json({ message: 'Not authorized' }) });
  const result = await submitAiTopicTracker(req, args, f.deps);
  assert.equal(result.error, 'not_saved'); assert.equal(result.saved, undefined);
});

test('questions and negative instructions never authorize a write', async () => {
  const f = fixture();
  for (const message of ['Show Arrays slot1 40 present?', 'Do not save Arrays slot1 40 present', 'Example: fill Arrays slot1 40 present',
    'Did I already log Arrays for slot1 with 40 present?', 'How do I log Arrays slot1 40 present', 'Can I log Arrays slot1 40 present?']) {
    assert.equal((await submitAiTopicTracker({ ...req, aiUserMessage: message }, args, f.deps)).error, 'clarify');
  }
  assert.equal(f.writes.length, 0);
});

test('academic writes reject archived/stale contexts and save under a short publication lease', async (t) => {
  const old = process.env.ACADEMIC_TERMS_ENABLED;
  process.env.ACADEMIC_TERMS_ENABLED = 'true';
  t.after(() => { if (old === undefined) delete process.env.ACADEMIC_TERMS_ENABLED; else process.env.ACADEMIC_TERMS_ENABLED = old; });
  const context = { term: { _id: 'current' }, currentTermId: 'current', revision: 3 };
  const f = fixture(); let leases = 0; let released = 0;
  const deps = { ...f.deps,
    acquireLease: async (revision) => { assert.equal(revision, 3); leases++; return { lease: 'lease', state: { currentTermId: 'current' } }; },
    releaseLease: async () => { released++; },
    write: async (request, res) => { assert.equal(getAcademicTermContext().lease, 'lease'); assert.equal(getAcademicTermContext().isWrite, true); res.json({ _id: 'entry' }); },
  };
  const request = { ...req, headers: { 'x-academic-revision': '3' } };
  await runWithAcademicTerm({ ...context, term: { _id: 'archived' } }, async () => {
    assert.equal((await submitAiTopicTracker(request, args, deps)).error, 'forbidden');
  });
  await runWithAcademicTerm(context, async () => {
    assert.equal((await submitAiTopicTracker({ ...request, headers: {} }, args, deps)).error, 'stale');
    assert.equal((await submitAiTopicTracker(request, args, deps)).saved, true);
  });
  assert.equal(leases, 1); assert.equal(released, 1);
});

test('saved tracker returns directly without another provider round', async () => {
  let generations = 0; let writes = 0;
  const request = Object.create({ headers: { 'x-academic-revision': '3' } });
  Object.assign(request, req);
  const result = await chatWithAi({ message: req.aiUserMessage, req: request }, {
    env: {}, now, reserveProviderCall: async () => {},
    client: { models: { generateContent: async () => { generations++; return { candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'submit_my_topic_tracker', args } }] } }] }; } } },
    executeTool: async (name, args, toolRequest) => { assert.equal(toolRequest.headers['x-academic-revision'], '3'); writes++; return { saved: true, message: 'Saved verified class.' }; },
  });
  assert.equal(result.saved, true); assert.equal(generations, 1); assert.equal(writes, 1);
});
