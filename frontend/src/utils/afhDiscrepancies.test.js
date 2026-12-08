import test from 'node:test';
import assert from 'node:assert/strict';
import { afhPunchDurationMinutes, buildAfhDiscrepancies } from './afhDiscrepancies.js';
import { mergeAfhDay } from './afhSnapshotCache.js';

const date = '2026-12-01';
function fixture() {
  const cases = [
    ['oif', 'IT', 'Present'], ['oif', 'CA26421', 'Permission'],
    ['oif', 'CT27008', 'WFH'], ['oif', 'IT', 'Incomplete'],
    ['leave', '', 'Absent'], ['week_off', '', 'Present'],
    ['week_off_oif', 'EXT-1', 'Present'], ['holiday_oif', 'IT', 'Leave'],
    ['leave_oif', 'EXT-2', 'Present'], ['oif', '', 'Present'],
  ];
  const trainers = cases.map((_, i) => ({ employeeId: String(i), name: `Trainer ${i}` }));
  return { trainers, loadedDates: [date], daySyncedAt: { [date]: '2026-12-01T12:00:00Z' },
    tomsGrid: { rows: cases.map(([attendanceType, oifNumber], i) => ({ trainer: trainers[i], days: { [date]: { attendanceType, oifNumber } } })) },
    records: cases.map(([, , status], i) => ({ associate_id: String(i), date, status, punch_in: '09:00', punch_out: '12:00' })) };
}

test('comparison reproduces report working/Present rules including distinct HRMS statuses', () => {
  const { daily, comparisons } = buildAfhDiscrepancies(fixture(), '2026-12', date);
  assert.equal(daily.length, 1);
  assert.deepEqual(daily[0], { date, trainers: 10, tomsWorking: 6, afhPresent: 5, both: 2, durationMatches: 0, tomsOnly: 4, afhOnly: 3, missingAfh: 0, unchecked: 0 });
  assert.equal(comparisons[4].kind, 'match'); // Leave / Absent is not a report discrepancy.
  assert.equal(comparisons[1].tomsDisplay, 'CA26421');
  assert.equal(comparisons[1].afhStatus, 'Permission');
  assert.equal(comparisons[8].kind, 'afhOnly'); // Leave OIF is not a report working type.
});

test('unsynced and missing TOMS data are unchecked; missing AFH records are separate', () => {
  const snapshot = fixture();
  snapshot.records = [];
  assert.equal(buildAfhDiscrepancies(snapshot, '2026-12', date).daily[0].missingAfh, 10);
  snapshot.loadedDates = [];
  assert.equal(buildAfhDiscrepancies(snapshot, '2026-12', date).daily[0].unchecked, 10);
  snapshot.loadedDates = [date];
  delete snapshot.tomsGrid;
  const result = buildAfhDiscrepancies(snapshot, '2026-12', date);
  assert.equal(result.daily[0].unchecked, 10);
  assert.equal(result.daily[0].tomsOnly, 0);
  assert.equal(result.comparisons[0].finding, 'TOMS data unavailable');
});

test('successful sync resolves discrepancies immediately and keeps cached TOMS data', () => {
  const previous = fixture();
  const next = mergeAfhDay(previous, { start: date, trainers: previous.trainers,
    records: previous.records.map(row => ({ ...row, status: 'Present' })), syncedAt: '2026-12-02T12:00:00Z' });
  assert.equal(buildAfhDiscrepancies(previous, '2026-12', date).daily[0].tomsOnly, 4);
  assert.equal(buildAfhDiscrepancies(next, '2026-12', date).daily[0].tomsOnly, 0);
  assert.equal(next.tomsGrid, previous.tomsGrid);
  assert.equal(buildAfhDiscrepancies(next, '2026-12', date).comparisons[0].syncedAt, '2026-12-02T12:00:00Z');
});

test('only current active snapshot roster is compared and future dates are excluded', () => {
  const snapshot = fixture();
  snapshot.trainers = snapshot.trainers.slice(0, 1);
  const result = buildAfhDiscrepancies(snapshot, '2026-12', date);
  assert.equal(result.comparisons.length, 1);
  assert.equal(result.daily[0].trainers, 1);
  assert.equal(buildAfhDiscrepancies(snapshot, '2026-12', '2026-11-30').daily.length, 0);
});

test('older sync response cannot restore a resolved discrepancy', () => {
  const previous = fixture();
  const corrected = mergeAfhDay(previous, { start: date, trainers: previous.trainers,
    records: previous.records.map(row => ({ ...row, status: 'Present' })), syncedAt: '2026-12-02T12:00:00Z' });
  const stale = mergeAfhDay(corrected, { start: date, trainers: previous.trainers,
    records: previous.records, syncedAt: '2026-12-01T12:00:00Z' });
  assert.equal(buildAfhDiscrepancies(stale, '2026-12', date).daily[0].tomsOnly, 0);
  assert.equal(stale.daySyncedAt[date], '2026-12-02T12:00:00Z');
});

test('WFH / OD require 8h and Permission requires 6h inclusive when TOMS is working', () => {
  for (const [status, threshold, end] of [['WFH', 8, '17:00'], ['OD', 8, '17:00'], ['Permission', 6, '15:00']]) {
    for (const [attendanceType, oifNumber] of [['oif', 'IT'], ['oif', 'CT27008'], ['week_off_oif', 'EXT-1'], ['holiday_oif', 'IT']]) {
      const snapshot = fixture();
      snapshot.trainers = snapshot.trainers.slice(0, 1);
      snapshot.tomsGrid.rows[0].days[date] = { attendanceType, oifNumber };
      snapshot.records = [{ associate_id: '0', date, status, punch_in: '09:00', punch_out: end }];
      let result = buildAfhDiscrepancies(snapshot, '2026-12', date);
      assert.equal(result.comparisons[0].kind, 'match', `${status} ${attendanceType} at boundary`);
      assert.equal(result.comparisons[0].afhStatus, status);
      assert.equal(result.daily[0].durationMatches, 1);
      assert.equal(result.daily[0].afhPresent, 0);
      assert.equal(result.daily[0].tomsOnly, 0);
      snapshot.records[0].punch_out = `${String(9 + threshold - 1).padStart(2, '0')}:59:59`;
      result = buildAfhDiscrepancies(snapshot, '2026-12', date);
      assert.equal(result.comparisons[0].kind, 'tomsOnly', `${status} one second short`);
      snapshot.records[0].punch_out = '18:00';
      assert.equal(buildAfhDiscrepancies(snapshot, '2026-12', date).comparisons[0].kind, 'match');
    }
  }
});

test('duration exemptions require punches and TOMS working; other statuses are not exempt', () => {
  const snapshot = fixture();
  snapshot.trainers = snapshot.trainers.slice(0, 1);
  snapshot.records = [{ associate_id: '0', date, status: 'WFH', punch_in: '', punch_out: '', duration: '09:00' }];
  assert.equal(buildAfhDiscrepancies(snapshot, '2026-12', date).comparisons[0].kind, 'tomsOnly');
  Object.assign(snapshot.records[0], { punch_in: '09:00', punch_out: '18:00' });
  for (const status of ['Absent', 'Incomplete', 'Leave']) {
    snapshot.records[0].status = status;
    assert.equal(buildAfhDiscrepancies(snapshot, '2026-12', date).comparisons[0].kind, 'tomsOnly');
  }
  snapshot.records[0].status = 'WFH';
  snapshot.tomsGrid.rows[0].days[date] = { attendanceType: 'leave', oifNumber: '' };
  assert.equal(buildAfhDiscrepancies(snapshot, '2026-12', date).daily[0].durationMatches, 0);
});

test('punch duration validates times, supports seconds and AM/PM, and rejects reversed punches', () => {
  assert.equal(afhPunchDurationMinutes({ punch_in: '09:00', punch_out: '17:00' }), 480);
  assert.equal(afhPunchDurationMinutes({ punch_in: '9:00 AM', punch_out: '5:00 PM' }), 480);
  assert.equal(afhPunchDurationMinutes({ punch_in: '12:00 am', punch_out: '12:00 pm' }), 720);
  assert.equal(afhPunchDurationMinutes({ punch_in: '09:00:01', punch_out: '17:00:00' }), 480 - 1 / 60);
  for (const [punch_in, punch_out] of [['', '17:00'], ['09:00', '—'], ['25:00', '17:00'], ['09:60', '17:00'], ['09:00:60', '17:00'], ['00:00 AM', '5:00 PM'], ['17:00', '09:00']]) {
    assert.equal(afhPunchDurationMinutes({ punch_in, punch_out }), null);
  }
});
