import { toAttendanceDateKey, TRAINER_ATTENDANCE_TRACKING_START } from './attendanceTracking.js';
import { isCampusSubjectOif, splitAttendanceOifNumbers } from './subjectOifCatalog.js';
import { ADMIN_TRAINER_EMPLOYEE_ID } from './trainerMappings.js';

export const IT_OIF_CODE = 'IT';
export const CA26421_OIF_CODE = 'CA26421';
export const IT_MOCK_PREP_HOURS = 7;
export const OIF_NUMBER_MAX_LENGTH = 120;
export const DEFAULT_IT_OIF_END_DATE = '2026-12-10';

const isItToken = (token) => token === IT_OIF_CODE || token === CA26421_OIF_CODE || token.startsWith(IT_OIF_CODE);

/** Trainers who default to an OIF on working days with no timetable classes. */
export const DEFAULT_NO_CLASS_OIF_BY_EMPLOYEE_ID = {
  [ADMIN_TRAINER_EMPLOYEE_ID]: CA26421_OIF_CODE,
};

export const isItOif = (oifNumber) => {
  const value = String(oifNumber || '').trim().toUpperCase();
  return value.startsWith(IT_OIF_CODE) || value === CA26421_OIF_CODE || value.startsWith(`${CA26421_OIF_CODE} `);
};

export const countsAsOifDay = (oifNumber) => {
  const value = String(oifNumber || '').trim();
  return Boolean(value) && !isItOif(value);
};

/** Non-campus OIFs (e.g. external sessions) allow manual class-hour entry. */
export const allowsManualClassHandlingHours = (oifNumber) => {
  const value = String(oifNumber || '').trim();
  if (!value || isItOif(value)) return false;
  const tokens = splitAttendanceOifNumbers(value);
  return !tokens.every((token) => isCampusSubjectOif(token) || isItToken(token));
};

export const resolveMockPrepHoursForOif = (oifNumber, mockPrepHours) =>
  (isItOif(oifNumber) ? IT_MOCK_PREP_HOURS : Number(mockPrepHours ?? 0));

export const resolveClassHandlingHoursForOif = (oifNumber, classHandlingHours) =>
  (isItOif(oifNumber) ? 0 : Number(classHandlingHours ?? 0));

export const applyItOifAttendanceRules = ({ oifNumber, mockPrepHours, classHandlingHours }) => ({
  mockPrepHours: resolveMockPrepHoursForOif(oifNumber, mockPrepHours),
  classHandlingHours: resolveClassHandlingHoursForOif(oifNumber, classHandlingHours),
});

/**
 * Fill blank working-day OIFs through 10 December 2026 with IT.
 * Callers exclude holidays, leave, week offs, and dates outside employment.
 * Otherwise default configured trainers on days with no class hours.
 * Does not override a saved/entered OIF; callers keep the field editable.
 */
export const resolveDefaultNoClassOif = ({
  employeeId,
  oifNumber,
  classHandlingHours = 0,
  date,
  hasLeaveApplication = false,
} = {}) => {
  const existing = String(oifNumber || '').trim();
  if (existing) return existing;
  const dateKey = toAttendanceDateKey(date);
  if (dateKey && dateKey >= toAttendanceDateKey(TRAINER_ATTENDANCE_TRACKING_START) && dateKey <= DEFAULT_IT_OIF_END_DATE) {
    return hasLeaveApplication ? '' : IT_OIF_CODE;
  }
  if (Number(classHandlingHours) > 0) return '';
  const fallback = DEFAULT_NO_CLASS_OIF_BY_EMPLOYEE_ID[String(employeeId || '').trim()];
  return fallback || '';
};
