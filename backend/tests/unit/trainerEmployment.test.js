import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSelfExitAttendanceClause,
  isBeforeTrainerJoiningDate,
  isImpersonationTargetVisible,
  isWithinLastWorkingMonth,
  shouldAutoMarkTrainerRelocated,
  shouldAutoMarkTrainerExit,
  isTrainerVisibleInUi,
} from '../../utils/trainerEmployment.js';

test('isBeforeTrainerJoiningDate is true for days before joining date', () => {
  const trainer = { joiningDate: new Date('2026-08-11T00:00:00.000Z') };
  assert.equal(isBeforeTrainerJoiningDate(trainer, new Date('2026-08-10T12:00:00.000Z')), true);
  assert.equal(isBeforeTrainerJoiningDate(trainer, new Date('2026-08-11T00:00:00.000Z')), false);
  assert.equal(isBeforeTrainerJoiningDate(trainer, new Date('2026-08-12T00:00:00.000Z')), false);
});

test('isBeforeTrainerJoiningDate returns false when joining date is missing', () => {
  assert.equal(isBeforeTrainerJoiningDate({}, new Date('2026-08-01T00:00:00.000Z')), false);
});

test('relocated trainer is marked relocated after the last working date and never treated as exit', () => {
  const trainer = {
    employmentStatus: 'relocated',
    resignationDate: new Date('2026-08-20T00:00:00.000Z'),
    includeInAttendanceUntilMonth: '2026-08',
  };

  assert.equal(shouldAutoMarkTrainerRelocated(trainer, new Date('2026-08-19T12:00:00.000Z')), false);
  assert.equal(shouldAutoMarkTrainerRelocated(trainer, new Date('2026-08-20T12:00:00.000Z')), false);
  assert.equal(shouldAutoMarkTrainerRelocated(trainer, new Date('2026-08-21T12:00:00.000Z')), true);
  assert.equal(shouldAutoMarkTrainerExit(trainer, new Date('2026-08-21T12:00:00.000Z')), false);
  assert.equal(isTrainerVisibleInUi(trainer, new Date('2026-09-01T00:00:00.000Z')), false);
});

test('buildSelfExitAttendanceClause scopes archived exit/transfer trainers through their last working month', () => {
  const rangeStart = new Date('2026-12-01T00:00:00.000Z');
  const rangeEnd = new Date('2026-12-31T00:00:00.000Z');
  const clause = buildSelfExitAttendanceClause({
    trainerId: { _id: 'trainer-1' },
    monthKey: '2026-12',
    rangeStart,
    rangeEnd,
    hiddenIds: ['other-hidden'],
  });
  assert.deepEqual(clause, {
    _id: 'trainer-1',
    employmentStatus: { $in: ['resigned', 'relocated'] },
    $and: [
      { $or: [{ joiningDate: { $lte: rangeEnd } }, { joiningDate: null }] },
      {
        $or: [
          { includeInAttendanceUntilMonth: { $gte: '2026-12' } },
          { resignationDate: { $gte: rangeStart } },
          { roleTransferEffectiveDate: { $gt: rangeStart } },
        ],
      },
    ],
  });
  assert.equal(
    buildSelfExitAttendanceClause({ trainerId: 'hidden-id', monthKey: '2026-12', rangeStart, rangeEnd, hiddenIds: ['hidden-id'] }),
    null
  );
  assert.equal(
    buildSelfExitAttendanceClause({ trainerId: null, monthKey: '2026-12', rangeStart, rangeEnd }),
    null
  );
});

test('isWithinLastWorkingMonth and isImpersonationTargetVisible include exited/transferred trainers only through their last working month', () => {
  const decExit = {
    showInRoster: false,
    employmentStatus: 'relocated',
    resignationDate: new Date('2026-12-20T00:00:00.000Z'),
    includeInAttendanceUntilMonth: '2026-12',
    roleTransferEffectiveDate: new Date('2026-12-21T00:00:00.000Z'),
  };
  const novExit = {
    showInRoster: false,
    employmentStatus: 'relocated',
    resignationDate: new Date('2026-11-30T00:00:00.000Z'),
    includeInAttendanceUntilMonth: '2026-11',
    roleTransferEffectiveDate: new Date('2026-11-30T00:00:00.000Z'),
  };
  const hiddenActive = { showInRoster: false, employmentStatus: 'active' };
  const visibleActive = { showInRoster: true, employmentStatus: 'active' };
  const dec = new Date('2026-12-21T00:00:00.000Z');
  const jan = new Date('2027-01-01T00:00:00.000Z');

  assert.equal(isWithinLastWorkingMonth(decExit, dec), true);
  assert.equal(isWithinLastWorkingMonth(decExit, jan), false);
  assert.equal(isWithinLastWorkingMonth(novExit, dec), false);
  assert.equal(isWithinLastWorkingMonth({ employmentStatus: 'resigned', roleTransferEffectiveDate: new Date('2027-01-01T00:00:00.000Z') }, dec), true);
  assert.equal(isWithinLastWorkingMonth({ employmentStatus: 'resigned', roleTransferEffectiveDate: new Date('2027-01-01T00:00:00.000Z') }, jan), false);
  assert.equal(isImpersonationTargetVisible(decExit, dec), true);
  assert.equal(isImpersonationTargetVisible(decExit, jan), false);
  assert.equal(isImpersonationTargetVisible(novExit, dec), false);
  assert.equal(isImpersonationTargetVisible(hiddenActive, dec), false);
  assert.equal(isImpersonationTargetVisible(visibleActive, dec), true);
  assert.equal(isImpersonationTargetVisible(null, dec), false);
});
