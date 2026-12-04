import test from 'node:test';
import assert from 'node:assert/strict';
import { validateAfhRange, filterAfhRecords, createAfhSource, buildAfhSnapshot, currentAfhMonth, saveAfhSnapshot } from '../../services/afhAttendanceService.js';

test('AFH only accepts bounded November and December 2026 dates', () => {
  validateAfhRange('2026-11-01', '2026-11-05');
  validateAfhRange('2026-12-31', '2026-12-31');
  for (const range of [['2026-11-01', '2026-11-06'], ['2026-11-31', '2026-11-31'],
    ['2026-12-99', '2026-12-99'], ['2025-11-01', '2025-11-02'],
    ['2026-11-30', '2026-12-01'], [undefined, undefined], [{}, {}]]) {
    assert.throws(() => validateAfhRange(...range), { statusCode: 400 });
  }
});

const payload = { ok: true, start: '2026-11-01', end: '2026-11-01', count: 2, records: [
  { associate_id: '123', name: 'MBU trainer', date: '2026-11-01', status: 'OD', comments: 'Pending — Manager', secret: 'excluded' },
  { associate_id: '456', name: 'Other campus', date: '2026-11-01', status: 'Present' },
] };
test('AFH excludes other associates by ID, retains HRMS comments and allowlists fields', () => {
  const rows = filterAfhRecords(payload, payload.start, payload.end, [{ employeeId: '123' }]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].comments, 'Pending — Manager');
  assert.equal(rows[0].punch_in, '');
  assert.equal(rows[0].secret, undefined);
  assert.deepEqual(filterAfhRecords(payload, payload.start, payload.end, []), []);
  assert.throws(() => filterAfhRecords({ ...payload, count: 9 }, payload.start, payload.end, []));
  assert.throws(() => filterAfhRecords(payload, '2026-12-01', '2026-12-01', []));
});

test('source sends credentials only in headers and shares short-lived requests', async () => {
  let calls = 0;
  let time = 0;
  const source = createAfhSource({ env: { ATTENDANCE_HRMS_EXPORT_URL: 'https://hrms.example/export', ATTENDANCE_SHARE_API_KEY: 'private-key' }, now: () => time,
    request: async (url, options) => {
      calls++;
      assert.equal(url.searchParams.get('start'), payload.start);
      assert.equal(url.href.includes('private-key'), false);
      assert.equal(options.headers['X-API-Key'], 'private-key');
      assert.equal(options.redirect, 'error');
      return { ok: true, json: async () => payload };
    } });
  await Promise.all([source(payload.start, payload.end), source(payload.start, payload.end)]);
  assert.equal(calls, 1);
  time = 61000;
  await source(payload.start, payload.end);
  assert.equal(calls, 2);
});

test('failed source requests can retry and missing configuration reports unavailable', async () => {
  await assert.rejects(createAfhSource({ env: {} })(payload.start, payload.end), { statusCode: 503 });
  let calls = 0;
  const source = createAfhSource({ env: { ATTENDANCE_HRMS_EXPORT_URL: 'https://hrms.example/export', ATTENDANCE_SHARE_API_KEY: 'key' },
    request: async () => { calls++; throw new Error('offline'); } });
  await assert.rejects(source(payload.start, payload.end));
  await assert.rejects(source(payload.start, payload.end));
  assert.equal(calls, 2);
});

test('saved snapshots always include the whole active roster and exclude former roster records', () => {
  const roster = [{ employeeId: '123', name: 'Active' }, { employeeId: '789', name: 'No HRMS data yet' }];
  const snapshot = buildAfhSnapshot('2026-11', roster, [{
    date: payload.start, syncedAt: new Date('2026-11-30T10:00:00Z'), records: payload.records,
  }]);
  assert.equal(snapshot.trainers.length, 2);
  assert.equal(snapshot.records.length, 1);
  assert.equal(snapshot.records[0].associate_id, '123');
  assert.deepEqual(snapshot.loadedDates, ['2026-11-01']);
  assert.equal(buildAfhSnapshot('2026-11', roster, []).trainers.length, 2);
  assert.equal(buildAfhSnapshot('2026-11', roster, []).syncedAt, null);
});

test('current AFH month follows India time across the UTC month boundary', () => {
  assert.equal(currentAfhMonth(new Date('2026-11-30T19:00:00Z')), '2026-12');
});

test('AFH normalizes employee IDs before storing snapshots', () => {
  const spaced = { ...payload, count: 1, records: [{ ...payload.records[0], associate_id: ' 123 ' }] };
  assert.equal(filterAfhRecords(spaced, payload.start, payload.end, [{ employeeId: '123' }])[0].associate_id, '123');
});

test('snapshot collisions retry the timestamp condition without upserting', async () => {
  const calls = [];
  const model = { updateOne: async (...args) => {
    calls.push(args);
    if (calls.length === 1) throw Object.assign(new Error('newer snapshot exists'), { code: 11000 });
  } };
  const day = { date: '2026-12-01', syncedAt: new Date('2026-12-01T10:00:00Z'), records: [] };
  await saveAfhSnapshot(model, day);
  assert.deepEqual(calls[0][0], calls[1][0]);
  assert.deepEqual(calls[0][0].$or[0], { syncedAt: { $lte: day.syncedAt } });
  assert.deepEqual(calls[0][2], { upsert: true });
  assert.equal(calls[1][2], undefined);
  await assert.rejects(saveAfhSnapshot({ updateOne: async () => { throw new Error('database unavailable'); } }, day), /database unavailable/);
});

