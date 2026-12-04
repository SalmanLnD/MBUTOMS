import test from 'node:test';
import assert from 'node:assert/strict';
import { getAfhMonthOptions, getAfhSnapshot, getAfhToday, mergeAfhDay, rememberAfhSnapshot } from './afhSnapshotCache.js';

test('AFH defaults and month options follow IST and expand through the current month', () => {
  assert.equal(getAfhToday(new Date('2026-11-30T19:00:00Z')), '2026-12-01');
  assert.deepEqual(getAfhMonthOptions('2027-01-03'), ['2027-01', '2026-12', '2026-11']);
});

test('cached snapshots survive remount and remain scoped by user session and month', () => {
  rememberAfhSnapshot('user-a:session-1:2026-12', { records: [{ associate_id: '1' }] });
  assert.equal(getAfhSnapshot('user-a:session-1:2026-12').records.length, 1);
  assert.equal(getAfhSnapshot('user-b:session-1:2026-12'), null);
  assert.equal(getAfhSnapshot('user-a:session-2:2026-12'), null);
  assert.equal(getAfhSnapshot('user-a:session-1:2026-11'), null);
});

test('new fragments replace their day, preserve other days and remove newly archived trainers', () => {
  const previous = {
    records: [
      { associate_id: '1', date: '2026-12-01', status: 'Absent' },
      { associate_id: '1', date: '2026-12-02', status: 'Present' },
      { associate_id: '2', date: '2026-12-02', status: 'Present' },
    ], loadedDates: ['2026-12-01', '2026-12-02'],
    daySyncedAt: { '2026-12-01': '2026-12-02T10:00:00Z', '2026-12-02': '2026-12-02T10:00:00Z' },
  };
  const next = mergeAfhDay(previous, { start: '2026-12-01', trainers: [{ employeeId: '1', name: 'Active' }, { employeeId: '3', name: 'No HRMS data' }],
    records: [], syncedAt: '2026-12-03T10:00:00Z' });
  assert.deepEqual(next.records, [{ associate_id: '1', date: '2026-12-02', status: 'Present' }]);
  assert.equal(next.trainers.length, 2);
  assert.equal(next.loadedDates.length, 2);
  assert.equal(next.latestSyncedAt, '2026-12-03T10:00:00Z');
  assert.equal(next.syncedAt, '2026-12-02T10:00:00Z');
  assert.equal(previous.records.length, 3);
  const outOfOrder = mergeAfhDay(next, { start: '2026-12-02', trainers: next.trainers, records: [], syncedAt: '2026-12-02T10:00:00Z' });
  assert.equal(outOfOrder.latestSyncedAt, '2026-12-03T10:00:00Z');
});
