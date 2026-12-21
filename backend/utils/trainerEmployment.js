import { getHiddenRosterTrainerIds } from './rosterFilter.js';
import { excludeArchivedExternalTrainers, isExternalTrainerArchived } from './externalTrainerArchive.js';
import { normalizeAttendanceDate } from './attendanceDates.js';

export const formatEmploymentMonthKey = (date) => {
  const value = normalizeAttendanceDate(date);
  return `${value.getUTCFullYear()}-${String(value.getUTCMonth() + 1).padStart(2, '0')}`;
};

export const getCurrentEmploymentMonthKey = () => formatEmploymentMonthKey(new Date());

export const isTrainerVisibleInUi = (trainer, referenceDate = new Date()) => {
  if (isExternalTrainerArchived(trainer, referenceDate)) return false;
  if (!['resigned', 'relocated'].includes(trainer?.employmentStatus)) return true;
  if (!trainer?.includeInAttendanceUntilMonth) return false;
  return trainer.includeInAttendanceUntilMonth >= formatEmploymentMonthKey(referenceDate);
};

/**
 * Whether an exited or transferred trainer is still within their last working
 * month (inclusive), matching self-view attendance visibility rules.
 */
export const isWithinLastWorkingMonth = (trainer, referenceDate = new Date()) => {
  if (!['resigned', 'relocated'].includes(trainer?.employmentStatus)) return false;
  const monthKey = formatEmploymentMonthKey(referenceDate);
  if (trainer.includeInAttendanceUntilMonth && trainer.includeInAttendanceUntilMonth >= monthKey) {
    return true;
  }
  if (trainer.resignationDate && formatEmploymentMonthKey(trainer.resignationDate) >= monthKey) {
    return true;
  }
  if (trainer.roleTransferEffectiveDate) {
    const effectiveDay = normalizeAttendanceDate(trainer.roleTransferEffectiveDate);
    const lastWorkingDay = new Date(effectiveDay.getTime() - 86_400_000);
    if (formatEmploymentMonthKey(lastWorkingDay) >= monthKey) {
      return true;
    }
  }
  return false;
};

export const isImpersonationTargetVisible = (trainer, referenceDate = new Date()) => {
  if (!trainer) return false;
  if (trainer.showInRoster !== false) return true;
  return isWithinLastWorkingMonth(trainer, referenceDate);
};

export const buildUiTrainerEmploymentFilter = (referenceDate = new Date()) => {
  const currentMonth = formatEmploymentMonthKey(referenceDate);
  return excludeArchivedExternalTrainers({
    $or: [
      { employmentStatus: { $nin: ['resigned', 'relocated'] } },
      { includeInAttendanceUntilMonth: { $gte: currentMonth } },
    ],
  }, referenceDate);
};

export const mergeUiTrainerFilter = async (baseFilter = {}, referenceDate = new Date()) => {
  const employmentClause = buildUiTrainerEmploymentFilter(referenceDate);
  if (!Object.keys(baseFilter).length) return employmentClause;
  return { $and: [baseFilter, employmentClause] };
};

/** Attendance grid lists only active trainers. */
export const mergeAttendanceUiTrainerFilter = async (baseFilter = {}) => ({ $and: [baseFilter, { status: 'active' }] });

export const buildActiveAttendanceFilter = async (baseFilter = {}) => {
  const hidden = await getHiddenRosterTrainerIds({ attendance: true });
  return { $and: [baseFilter, { status: 'active' }, { $or: [
    { directoryReactivatedAt: { $ne: null } },
    { showInRoster: { $ne: false }, ...(hidden.length ? { _id: { $nin: hidden } } : {}) },
  ] }] };
};

/**
 * Allows an exited or transferred trainer-like user to view their own
 * read-only attendance through their last working month.
 */
export const buildSelfExitAttendanceClause = ({
  trainerId,
  monthKey,
  rangeStart,
  rangeEnd,
  hiddenIds = [],
} = {}) => {
  const resolvedId = trainerId?._id || trainerId;
  if (!resolvedId || !monthKey || !rangeStart || !rangeEnd) return null;
  if (hiddenIds.some((id) => id?.toString() === resolvedId.toString())) return null;
  return {
    _id: resolvedId,
    employmentStatus: { $in: ['resigned', 'relocated'] },
    $and: [
      { $or: [{ joiningDate: { $lte: rangeEnd } }, { joiningDate: null }] },
      {
        $or: [
          { includeInAttendanceUntilMonth: { $gte: monthKey } },
          { resignationDate: { $gte: rangeStart } },
          { roleTransferEffectiveDate: { $gt: rangeStart } },
        ],
      },
    ],
  };
};

/** Only active rows are refreshed; the sheet sync freezes inactive rows in Exit. */
export const mergeAttendanceExportTrainerFilter = async (baseFilter = {}) => {
  return buildActiveAttendanceFilter(baseFilter);
};

export const shouldAutoMarkTrainerRelocated = (trainer, date) => {
  if (trainer?.employmentStatus !== 'relocated' || !trainer?.resignationDate) return false;
  const lastWorkingDate = normalizeAttendanceDate(trainer.resignationDate);
  const day = normalizeAttendanceDate(date);
  return day > lastWorkingDate;
};

// The recorded last working day remains an attendance day for either exit type.
export const isAfterTrainerLastWorkingDay = (trainer, date) => {
  if (!['resigned', 'relocated'].includes(trainer?.employmentStatus) || !trainer?.resignationDate) return false;
  return normalizeAttendanceDate(date) > normalizeAttendanceDate(trainer.resignationDate);
};

export const isThroughTrainerLastWorkingDay = (trainer, date) => {
  if (!['resigned', 'relocated'].includes(trainer?.employmentStatus) || !trainer?.resignationDate) return false;
  return normalizeAttendanceDate(date) <= normalizeAttendanceDate(trainer.resignationDate);
};

export const shouldAutoMarkTrainerExit = (trainer, date) => {
  if (!trainer?.resignationDate) return false;
  const resignDate = normalizeAttendanceDate(trainer.resignationDate);
  const day = normalizeAttendanceDate(date);

  if (trainer?.employmentStatus === 'resigned') return day >= resignDate;
  return false;
};

/** Days before a trainer's joining date should not inherit timetable class hours. */
export const isBeforeTrainerJoiningDate = (trainer, date) => {
  if (!trainer?.joiningDate) return false;
  const joinDate = normalizeAttendanceDate(trainer.joiningDate);
  const day = normalizeAttendanceDate(date);
  return day < joinDate;
};

export const resignationMonthKeyFromDate = (date) => formatEmploymentMonthKey(date);
