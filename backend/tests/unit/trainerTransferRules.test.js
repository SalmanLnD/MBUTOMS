import test from 'node:test';
import assert from 'node:assert/strict';
import Schedule from '../../models/Schedule.js';
import Subject from '../../models/Subject.js';
import { normalizeAttendanceDate } from '../../utils/attendanceDates.js';
import { trainerHasOwnedSlots } from '../../utils/trainerSlotCounts.js';
import { shouldRequirePermanentReplacement } from '../../utils/trainerTransferRules.js';

test('exit without assigned classes does not require permanent replacement', () => {
  assert.equal(shouldRequirePermanentReplacement({ mode: 'resign', hasAssignedClasses: false }), false);
  assert.equal(shouldRequirePermanentReplacement({ mode: 'relocate', hasAssignedClasses: false }), false);
});

test('exit with assigned classes requires permanent replacement', () => {
  assert.equal(shouldRequirePermanentReplacement({ mode: 'resign', hasAssignedClasses: true }), true);
  assert.equal(shouldRequirePermanentReplacement({ mode: 'relocate', hasAssignedClasses: true }), true);
});

test('direct permanent replacement always requires a replacement trainer', () => {
  assert.equal(shouldRequirePermanentReplacement({ mode: 'replacement', hasAssignedClasses: false }), true);
  assert.equal(shouldRequirePermanentReplacement({ mode: 'replacement', hasAssignedClasses: true }), true);
});

test('internal transfer only counts owned schedules inside their training dates', async (t) => {
  t.mock.method(Subject, 'find', () => ({ select: () => ({ lean: async () => [
    { _id: 'idsa', code: '22CS102033', startDate: '2026-07-13', endDate: '2026-11-06' },
    { _id: 'pstj', code: '22CA102006', startDate: '2026-07-13', endDate: '2026-11-10' },
  ] }) }));

  const find = t.mock.method(Schedule, 'find', () => ({ select: () => ({ lean: async () => [
    { subject: 'idsa' },
    { subjectCode: '22CA102006' },
  ] }) }));
  const trainer = { employeeId: '100001', scheduleTrainerCodes: ['legacy-code'] };

  for (const [date, expected] of [
    ['2026-07-12', false],
    ['2026-07-13', true],
    ['2026-11-10', true],
    ['2026-11-30', false],
  ]) {
    const lastWorkingDate = normalizeAttendanceDate(date);
    const hasAssignedClasses = await trainerHasOwnedSlots(trainer, lastWorkingDate);
    assert.equal(shouldRequirePermanentReplacement({ mode: 'relocate', hasAssignedClasses }), expected, date);
    assert.deepEqual(find.mock.calls.at(-1).arguments[0], {
      trainerCode: { $in: ['100001', 'legacy-code'] },
      $or: [{ ownershipStartDate: null }, { ownershipStartDate: { $lte: lastWorkingDate } }],
    });
  }
});
