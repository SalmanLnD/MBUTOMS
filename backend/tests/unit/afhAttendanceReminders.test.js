import test from 'node:test';
import assert from 'node:assert/strict';
import { afhPendingReason, groupAfhPending, sendAfhAttendanceReminders } from '../../services/afhAttendanceReminders.js';

const roster = [{ _id: 't1', employeeId: '123', name: 'Alice' }, { _id: 't2', employeeId: '456', name: 'Bob' }];
const record = (date, status = 'Incomplete', extras = {}) => ({ associate_id: '123', name: 'Alice', date, status, punch_in: '09:00', punch_out: '', ...extras });
const clock = new Date('2026-11-03T12:30:00Z');
const dependencies = (overrides = {}) => ({
  now: () => clock,
  actor: async () => ({ _id: 'admin', role: 'admin' }), trainers: async () => roster,
  snapshots: async () => [{ date: '2026-11-01', records: [record('2026-11-01')] }, { date: '2026-11-02', records: [] }],
  users: async () => [{ _id: 'u1', trainer: 't1' }, { _id: 'u2', trainer: 't2' }],
  source: async date => ({ payload: { ok: true, start: date, end: date, count: 1, records: [record(date)] }, syncedAt: clock.toISOString() }),
  save: async () => {}, ...overrides,
});

test('pending reasons cover absent/incomplete/missing punches but not leave, off or complete attendance', () => {
  assert.equal(afhPendingReason(record('2026-11-01')), 'Incomplete; missing punch-out');
  assert.equal(afhPendingReason(record('2026-11-01', 'Present')), 'missing punch-out');
  assert.equal(afhPendingReason(record('2026-11-01', 'Absent', { punch_in: '' })), 'Absent; missing punch-in and punch-out');
  assert.equal(afhPendingReason(record('2026-11-01', 'Present', { punch_out: '18:00' })), '');
  assert.equal(afhPendingReason(record('2026-11-01', 'Present', { punch_in: '', comments: 'Present — Approve for all day' })), '');
  for (const status of ['Leave', 'W.O', 'Holiday', 'OD', 'WFH', 'Break']) assert.equal(afhPendingReason(record('2026-11-01', status)), '');
  const groups = groupAfhPending([record('2026-11-01'), record('2026-11-01'), record('2026-11-04'), record('2026-11-01', 'Absent', { associate_id: 'archived' })], roster, '2026-11-03');
  assert.equal(groups.size, 1);
  assert.equal(groups.get('123').length, 1);
});

test('6pm reminder lists all pending dates once per trainer/day and excludes already regularized records', async () => {
  const sent = new Map(), checked = [], saved = [];
  const deps = dependencies({ source: async date => {
    checked.push(date);
    const row = record(date, date === '2026-11-01' ? 'Present' : 'Absent', { punch_in: '', punch_out: '' });
    if (date === '2026-11-01') { row.punch_in = '09:00'; row.punch_out = '18:00'; }
    return { payload: { ok: true, start: date, end: date, count: 1, records: [row] }, syncedAt: clock.toISOString() };
  }, save: async day => saved.push(day),
    create: async (key, data) => { if (sent.has(key)) return false; sent.set(key, data); return true; } });
  assert.equal((await sendAfhAttendanceReminders(new Date('2026-11-03T12:29:59Z'), deps)).sent, 0);
  assert.equal(checked.length, 0);
  assert.equal((await sendAfhAttendanceReminders(clock, deps)).sent, 1);
  assert.deepEqual(checked.sort(), ['2026-11-01', '2026-11-02', '2026-11-03']);
  const message = sent.get('afh-reminder:2026-11-03:u1').message;
  assert.match(message, /2026-11-03: Absent; missing punch-in and punch-out/);
  assert.doesNotMatch(message, /2026-11-01/);
  assert.match(message, /regularization in HRMS/);
  assert.equal(saved.length, 3);
  assert.equal((await sendAfhAttendanceReminders(clock, deps)).sent, 0);
});

test('reminder preserves every pending date in the inbox message', async () => {
  const messages = [];
  const result = await sendAfhAttendanceReminders(clock, dependencies({ create: async (_key, data) => { messages.push(data); return true; } }));
  assert.equal(result.sent, 1);
  assert.match(messages[0].message, /2026-11-01: Incomplete/);
  assert.match(messages[0].message, /2026-11-03: Incomplete/);
  assert.match(messages[0].pushMessage, /3 pending HRMS attendance dates/);
});

test('failed historical refresh retries before sending any stale or incomplete lists', async () => {
  const sent = [];
  const result = await sendAfhAttendanceReminders(clock, dependencies({
    source: async date => {
      if (date === '2026-11-01') throw new Error('HRMS offline');
      return { payload: { ok: true, start: date, end: date, count: 2, records: [record(date), record(date, 'Absent', { associate_id: '456', name: 'Bob' })] }, syncedAt: clock.toISOString() };
    }, create: async (_key, data) => { sent.push(data); return true; },
  }));
  assert.equal(result.retry, true);
  assert.deepEqual(result.failedDates, ['2026-11-01']);
  assert.deepEqual(sent.map(item => item.recipient), []);
});

test('a previously complete historical date which becomes pending is included', async () => {
  const messages = [];
  await sendAfhAttendanceReminders(clock, dependencies({
    snapshots: async () => [{ date: '2026-11-01', syncedAt: new Date('2026-11-02T10:00:00Z'), records: [record('2026-11-01', 'Present', { punch_out: '18:00' })] }],
    create: async (_key, value) => { messages.push(value.message); return true; },
  }));
  assert.match(messages[0], /2026-11-01: Incomplete/);
});

test('retries reuse dates already verified after today’s 6pm cutoff', async () => {
  const checked = [];
  const result = await sendAfhAttendanceReminders(clock, dependencies({
    snapshots: async () => ['2026-11-01', '2026-11-02', '2026-11-03'].map(date => ({ date, syncedAt: clock, records: [] })),
    source: async date => { checked.push(date); throw new Error('Verified dates must not refetch'); },
    create: async () => { throw new Error('No pending records'); },
  }));
  assert.equal(result.sent, 0);
  assert.equal(result.retry, false);
  assert.equal(checked.length, 0);
});

test('a delayed retry refreshes stale pending punches before notifying', async () => {
  const refreshed = [], messages = [];
  const result = await sendAfhAttendanceReminders(clock, dependencies({
    now: () => new Date('2026-11-03T14:30:00Z'),
    snapshots: async () => ['2026-11-01', '2026-11-02', '2026-11-03'].map(date => ({ date, syncedAt: clock, records: [record(date)] })),
    source: async date => { refreshed.push(date); return { payload: { ok: true, start: date, end: date, count: 1, records: [record(date, 'Present', { punch_out: '18:30' })] }, syncedAt: '2026-11-03T14:30:00Z' }; },
    create: async (_key, value) => { messages.push(value); return true; },
  }));
  assert.equal(result.sent, 0);
  assert.equal(result.retry, false);
  assert.equal(messages.length, 0);
  assert.deepEqual(refreshed.sort(), ['2026-11-01', '2026-11-02', '2026-11-03']);
});

test('missing historical snapshot dates are checked and no reminders send if today or a missing gap cannot be verified', async () => {
  const checked = [];
  const result = await sendAfhAttendanceReminders(clock, dependencies({
    snapshots: async () => [], source: async date => { checked.push(date); throw new Error('offline'); },
    create: async () => { throw new Error('Must not send on stale/missing data'); },
  }));
  assert.deepEqual(checked.sort(), ['2026-11-01', '2026-11-02', '2026-11-03']);
  assert.equal(result.sent, 0);
  assert.equal(result.retry, true);
});
