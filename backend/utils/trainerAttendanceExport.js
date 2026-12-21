import Trainer from '../models/Trainer.js';
import TrainerDailyAttendance from '../models/TrainerDailyAttendance.js';
import Leave from '../models/Leave.js';
import Schedule from '../models/Schedule.js';
import {
  getAttendanceCalendarDates,
  getAttendanceMonthRange,
  isAttendanceSundayDate,
  toAttendanceDateKey,
  TRAINER_ATTENDANCE_TRACKING_START,
} from './attendanceDates.js';
import { getAttendanceToday } from './attendanceTracking.js';
import { computeClassHandlingHoursBatch } from './trainerClassHoursBatch.js';
import { mergeAttendanceExportTrainerFilter, shouldAutoMarkTrainerExit, shouldAutoMarkTrainerRelocated, isBeforeTrainerJoiningDate } from './trainerEmployment.js';
import {
  isBulkReplacementOnlyTrainer,
  isDateInsideReplacementWindow,
  loadBulkReplacementAttendanceWindows,
} from './bulkReplacementAttendance.js';
import { resolveTrainerScheduleCodes } from './trainerMappings.js';
import { getLeaveOverlapFilter, isDateWithinLeave } from './leaveDateRange.js';
import { getLeaveWeekdayScheduleIds, isFullDayLeave } from './leaveScope.js';
import { SPECIAL_CLASS_FIELDS } from './specialClass.js';
import { getCancellationMapForRange, hasUncancelledClassOnDate } from './leaveAffectedClasses.js';
import {
  applyOwnershipFloorsToTrainerSchedules,
  inheritedOwnershipFloorsByTrainer,
} from './trainerTimetableOwnership.js';
import {
  applyItOifAttendanceRules,
  allowsManualClassHandlingHours,
  DEFAULT_IT_OIF_END_DATE,
  isItOif,
  IT_OIF_CODE,
  resolveDefaultNoClassOif,
} from './attendanceOifRules.js';
import {
  attendanceTypeUsesOifNumber,
  formatTrainerAttendanceOifDisplay,
  isLeaveAttendanceType,
  resolveApprovedLeaveAttendanceType,
  TRAINER_ATTENDANCE_TYPES,
} from './trainerAttendanceTypes.js';
import { formatFoodAllowance } from './foodAllowanceTypes.js';
import {
  loadOfficialHolidayMap,
  resolveOfficialHolidayAttendance,
} from './officialHolidays.js';

const TRACKING_START_MONTH = '2026-07';
const DAILY_FIELDS = ['OIF', 'Mock', 'Class', 'Food Allowance'];

const monthIndex = (monthKey) => {
  const [year, month] = monthKey.split('-').map(Number);
  return year * 12 + month - 1;
};

const monthKeyFromIndex = (index) =>
  `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;

const currentMonthKey = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
};

export const getAttendanceExportMonthKeys = () => {
  const start = monthIndex(TRACKING_START_MONTH);
  const end = monthIndex(currentMonthKey());
  if (end < start) return [TRACKING_START_MONTH];
  return Array.from({ length: end - start + 1 }, (_, offset) =>
    monthKeyFromIndex(start + offset)
  );
};

const formatDateHeader = (dateKey) => {
  const [year, month, day] = dateKey.split('-').map(Number);
  return new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  }).format(new Date(Date.UTC(year, month - 1, day, 12)));
};

const buildDecemberExitRows = (trainers, exportRowsById, sourceDateKeys, rangeEnd) => {
  const year = getAttendanceToday().getUTCFullYear();
  const start = `${year}-12-01`;
  const end = `${year}-12-31`;
  const startDate = new Date(`${start}T00:00:00.000Z`);
  const endDate = new Date(`${end}T00:00:00.000Z`);
  const dates = getAttendanceCalendarDates(startDate, endDate);
  const dateKeys = dates.map(toAttendanceDateKey);
  const headers = [['Trainer', 'Employee ID', 'Last Working Day'], ['', '', '']];
  dateKeys.forEach((key) => {
    headers[0].push(formatDateHeader(key), '', '', '');
    headers[1].push(...DAILY_FIELDS);
  });
  const rows = trainers.map((trainer) => {
    const transferEffectiveDate = toAttendanceDateKey(trainer.roleTransferEffectiveDate);
    const resignationDate = toAttendanceDateKey(trainer.resignationDate);
    const transferLwd = transferEffectiveDate
      ? toAttendanceDateKey(new Date(new Date(`${transferEffectiveDate}T00:00:00.000Z`).getTime() - 86400000))
      : '';
    const lastWorkingDate = resignationDate || transferLwd;
    const row = [trainer.name || '', trainer.employeeId || '', lastWorkingDate ? formatDateHeader(lastWorkingDate) : ''];
    const exportRow = exportRowsById.get(trainer._id.toString()) || [];
    dateKeys.forEach((dateKey) => {
      if (lastWorkingDate && dateKey > lastWorkingDate) {
        row.push('Exit', 0, 0, formatFoodAllowance(''));
        return;
      }
      if (dateKey > rangeEnd) {
        row.push('', '', '', '');
        return;
      }
      const sourceDateIndex = sourceDateKeys.indexOf(dateKey);
      if (sourceDateIndex < 0) {
        row.push('', '', '', '');
        return;
      }
      const offset = 2 + sourceDateIndex * DAILY_FIELDS.length;
      row.push(...exportRow.slice(offset, offset + DAILY_FIELDS.length));
    });
    return row;
  });
  return { rows: headers.concat(rows), dateGroupSize: DAILY_FIELDS.length, frozenRows: 2, frozenColumns: 3 };
};

export const buildTrainerAttendanceExportPayload = async () => {
  const today = getAttendanceToday();
  const monthKeys = getAttendanceExportMonthKeys();
  const [endYear, endMonth] = monthKeys[monthKeys.length - 1].split('-').map(Number);
  const { endDate: monthEnd } = getAttendanceMonthRange(endYear, endMonth);
  const rangeEnd = monthEnd > today ? today : monthEnd;
  const dates = getAttendanceCalendarDates(TRAINER_ATTENDANCE_TRACKING_START, rangeEnd);
  const dateKeys = dates.map(toAttendanceDateKey);

  const trainerRowsRaw = await Trainer.find(
    await mergeAttendanceExportTrainerFilter({})
  )
    .select('name employeeId status directoryReactivatedAt scheduleTrainerCodes employmentStatus resignationDate joiningDate createdAsBulkReplacement replacementAttendanceFrom replacementAttendanceTo')
    .sort({ name: 1 })
    .lean();
  const decemberYear = today.getUTCFullYear();
  const decemberExitTrainers = await Trainer.find({
    $or: [
      {
        employmentStatus: { $in: ['resigned', 'relocated'] },
        resignationDate: {
          $gte: new Date(`${decemberYear}-12-01T00:00:00.000Z`),
          $lte: new Date(`${decemberYear}-12-31T00:00:00.000Z`),
        },
      },
      {
        roleTransferEffectiveDate: {
          $gte: new Date(`${decemberYear}-12-01T00:00:00.000Z`),
          $lte: new Date(`${decemberYear}-12-31T00:00:00.000Z`),
        },
      },
    ],
  })
    .select('name employeeId status directoryReactivatedAt scheduleTrainerCodes employmentStatus resignationDate roleTransferEffectiveDate joiningDate createdAsBulkReplacement replacementAttendanceFrom replacementAttendanceTo')
    .sort({ name: 1 })
    .lean();
  const decemberExitRoster = decemberExitTrainers.filter((trainer) => {
    if (['135130', '135401', '135938'].includes(String(trainer.employeeId))) return false;
    const resignationDate = toAttendanceDateKey(trainer.resignationDate);
    const transferEffectiveDate = toAttendanceDateKey(trainer.roleTransferEffectiveDate);
    const lastWorkingDate = resignationDate || (transferEffectiveDate
      ? toAttendanceDateKey(new Date(new Date(`${transferEffectiveDate}T00:00:00.000Z`).getTime() - 86400000))
      : '');
    return ![`${decemberYear}-12-13`, `${decemberYear}-12-14`].includes(lastWorkingDate);
  });
  const replacementWindows = await loadBulkReplacementAttendanceWindows();
  // Keep bulk-replacement-only trainers for months that intersect their window;
  // for other months they are still present in the continuous sheet, with
  // out-of-window dates marked "Other base".
  const trainerRows = trainerRowsRaw.filter((trainer) => {
    if (!isBulkReplacementOnlyTrainer(trainer, replacementWindows)) return true;
    const window = replacementWindows.get(trainer._id.toString());
    if (!window) return false;
    return window.from <= rangeEnd && window.to >= TRAINER_ATTENDANCE_TRACKING_START;
  });
  const calculationTrainerRows = [...new Map(
    [...trainerRows, ...decemberExitTrainers].map((trainer) => [trainer._id.toString(), trainer])
  ).values()];
  const trainerIds = calculationTrainerRows.map((trainer) => trainer._id);
  const codesByTrainer = new Map(
    calculationTrainerRows.map((trainer) => [
      trainer._id.toString(),
      resolveTrainerScheduleCodes(trainer),
    ])
  );
  const allScheduleCodes = [...new Set([...codesByTrainer.values()].flat())];

  const [logs, classHours, leaveApplications, schedules, holidayMap, cancellationMap] = await Promise.all([
    TrainerDailyAttendance.find({
      trainer: { $in: trainerIds },
      date: { $gte: TRAINER_ATTENDANCE_TRACKING_START, $lte: rangeEnd },
    }).lean(),
    computeClassHandlingHoursBatch(trainerIds, dates, null, calculationTrainerRows),
    Leave.find({
      trainer: { $in: trainerIds },
      status: { $in: ['pending', 'approved'] },
      ...getLeaveOverlapFilter(TRAINER_ATTENDANCE_TRACKING_START, rangeEnd),
    })
      .select('trainer startDate endDate reason requestType scope affectedSchedules status')
      .lean(),
    Schedule.find({ trainerCode: { $in: allScheduleCodes } })
      .select(`_id trainerCode day ${SPECIAL_CLASS_FIELDS}`)
      .lean(),
    loadOfficialHolidayMap(TRAINER_ATTENDANCE_TRACKING_START, rangeEnd),
    getCancellationMapForRange(TRAINER_ATTENDANCE_TRACKING_START, rangeEnd, { includeSubjectDates: true }),
  ]);

  const logsByTrainerDate = new Map(
    logs.map((log) => [
      `${log.trainer.toString()}|${toAttendanceDateKey(log.date)}`,
      log,
    ])
  );
  const schedulesByCode = new Map();
  schedules.forEach((schedule) => {
    if (!schedulesByCode.has(schedule.trainerCode)) {
      schedulesByCode.set(schedule.trainerCode, []);
    }
    schedulesByCode.get(schedule.trainerCode).push(schedule);
  });
  const schedulesByTrainer = new Map(
    calculationTrainerRows.map((trainer) => [
      trainer._id.toString(),
      (codesByTrainer.get(trainer._id.toString()) || [])
        .flatMap((code) => schedulesByCode.get(code) || []),
    ])
  );
  const ownershipFloors = await inheritedOwnershipFloorsByTrainer(trainerIds);
  applyOwnershipFloorsToTrainerSchedules(schedulesByTrainer, ownershipFloors);

  const leaveApplicationKeys = new Set();
  const fullDayLeaveKeys = new Set();
  const breakDateKeys = new Set();
  leaveApplications.forEach((leave) => {
    const trainerId = leave.trainer.toString();
    dates.forEach((date) => {
      if (isDateWithinLeave(date, leave)) {
        leaveApplicationKeys.add(`${trainerId}|${toAttendanceDateKey(date)}`);
      }
    });
    if (leave.status !== 'approved') return;
    const dayScheduleIds = getLeaveWeekdayScheduleIds(
      leave,
      schedulesByTrainer.get(trainerId) || []
    );
    if (!isFullDayLeave(leave, { dayScheduleIds })) return;
    dates.forEach((date) => {
      if (isDateWithinLeave(date, leave)) {
        fullDayLeaveKeys.add(`${trainerId}|${toAttendanceDateKey(date)}`);
        if (leave.requestType === 'break') breakDateKeys.add(`${trainerId}|${toAttendanceDateKey(date)}`);
      }
    });
  });

  const dateHeader = ['Trainer', 'Employee ID'];
  const fieldHeader = ['', ''];
  dateKeys.forEach((dateKey) => {
    dateHeader.push(formatDateHeader(dateKey), '', '', '');
    fieldHeader.push(...DAILY_FIELDS);
  });

  const authoritativeDates = [];
  const exportRows = calculationTrainerRows.map((trainer) => {
      const trainerId = trainer._id.toString();
      const values = [trainer.name || '', trainer.employeeId || ''];
      dateKeys.forEach((dateKey) => {
        const key = `${trainerId}|${dateKey}`;
        const log = logsByTrainerDate.get(key);
        const onLeave = fullDayLeaveKeys.has(key);
        if (log && trainer.employeeId) {
          authoritativeDates.push({ employeeId: trainer.employeeId, date: dateKey });
        }
        const [year, month, day] = dateKey.split('-').map(Number);
        const date = new Date(Date.UTC(year, month - 1, day));
        const isSunday = isAttendanceSundayDate(date);
        let attendanceType = log?.attendanceType || TRAINER_ATTENDANCE_TYPES.OIF;
        let oifNumber = log?.oifNumber || '';
        let mockPrepHours = log?.mockPrepHours || 0;
        let classHandlingHours = classHours.get(key) || 0;
        const replacementWindow = replacementWindows.get(trainer._id.toString());

        if (
          isBulkReplacementOnlyTrainer(trainer, replacementWindows)
          && replacementWindow
          && !isDateInsideReplacementWindow(replacementWindow, date)
        ) {
          values.push('Other base', 0, 0, formatFoodAllowance(''));
          return;
        }

        if (shouldAutoMarkTrainerExit(trainer, date) || shouldAutoMarkTrainerRelocated(trainer, date)) {
          attendanceType = TRAINER_ATTENDANCE_TYPES.EXIT;
          oifNumber = '';
          mockPrepHours = 0;
          classHandlingHours = 0;
        } else if (isBeforeTrainerJoiningDate(trainer, date)) {
          attendanceType = TRAINER_ATTENDANCE_TYPES.OIF;
          oifNumber = '';
          mockPrepHours = 0;
          classHandlingHours = 0;
        } else if (holidayMap.has(dateKey) && !breakDateKeys.has(key) && !(onLeave && isSunday)) {
          const resolved = resolveOfficialHolidayAttendance(log);
          attendanceType = resolved.attendanceType;
          oifNumber = attendanceTypeUsesOifNumber(attendanceType)
            ? (log?.oifNumber || '')
            : '';
          if (resolved.isNonWorking) {
            mockPrepHours = 0;
            classHandlingHours = 0;
          } else if (log?.oifEntryMode === 'other' || allowsManualClassHandlingHours(oifNumber)) {
            mockPrepHours = Number(log?.mockPrepHours || 0);
            classHandlingHours = log?.classHandlingHours != null
              ? Number(log.classHandlingHours)
              : 0;
          } else {
            const applied = applyItOifAttendanceRules({
              oifNumber,
              mockPrepHours,
              classHandlingHours,
            });
            mockPrepHours = applied.mockPrepHours;
            classHandlingHours = applied.classHandlingHours;
          }
        } else if (onLeave) {
          if (!log && trainer.employeeId) {
            authoritativeDates.push({ employeeId: trainer.employeeId, date: dateKey });
          }
          const weekday = new Date(`${dateKey}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long' });
          const replacementRequired = hasUncancelledClassOnDate(schedulesByTrainer.get(trainerId) || [], dateKey, weekday, cancellationMap);
          attendanceType = breakDateKeys.has(key) ? TRAINER_ATTENDANCE_TYPES.BREAK
            : resolveApprovedLeaveAttendanceType(isSunday, log?.attendanceType, replacementRequired);
          oifNumber = attendanceTypeUsesOifNumber(attendanceType)
            ? (log?.oifNumber || '')
            : '';
          mockPrepHours = 0;
          classHandlingHours = 0;
        } else if (!log && isSunday) {
          attendanceType = TRAINER_ATTENDANCE_TYPES.WEEK_OFF;
          oifNumber = '';
          mockPrepHours = 0;
          classHandlingHours = 0;
        } else if (
          isSunday
          && attendanceType !== TRAINER_ATTENDANCE_TYPES.OIF
          && isLeaveAttendanceType(attendanceType)
        ) {
          oifNumber = attendanceTypeUsesOifNumber(attendanceType)
            ? (log?.oifNumber || '')
            : '';
          mockPrepHours = 0;
          classHandlingHours = 0;
        } else {
          if (attendanceType === TRAINER_ATTENDANCE_TYPES.OIF) {
            oifNumber = resolveDefaultNoClassOif({
              employeeId: trainer.employeeId,
              oifNumber,
              classHandlingHours,
              date,
              hasLeaveApplication: leaveApplicationKeys.has(key),
            });
            if (
              !log
              && trainer.employeeId
              && oifNumber === IT_OIF_CODE
              && dateKey >= '2026-12-01'
              && dateKey <= DEFAULT_IT_OIF_END_DATE
            ) {
              authoritativeDates.push({ employeeId: trainer.employeeId, date: dateKey });
            }
          }
          if (!isItOif(oifNumber) && (log?.oifEntryMode === 'other' || allowsManualClassHandlingHours(oifNumber))) {
            mockPrepHours = Number(log?.mockPrepHours || 0);
            classHandlingHours = log?.classHandlingHours != null
              ? Number(log.classHandlingHours)
              : 0;
          } else {
            const resolved = applyItOifAttendanceRules({
              oifNumber,
              mockPrepHours,
              classHandlingHours,
            });
            mockPrepHours = resolved.mockPrepHours;
            classHandlingHours = resolved.classHandlingHours;
          }
        }

        values.push(
          formatTrainerAttendanceOifDisplay(attendanceType, oifNumber),
          Number(mockPrepHours || 0),
          Number(classHandlingHours || 0),
          formatFoodAllowance(log?.foodAllowance)
        );
      });
      return values;
    });

  const exportRowsById = new Map(calculationTrainerRows.map((trainer, index) => [trainer._id.toString(), exportRows[index]]));
  const activeExportRows = trainerRows.map((trainer) => exportRowsById.get(trainer._id.toString())).filter(Boolean);

  return {
    syncVersion: 3,
    decemberExits: buildDecemberExitRows(decemberExitRoster, exportRowsById, dateKeys, toAttendanceDateKey(rangeEnd)),
    inactiveEmployeeIds: (await Trainer.find({ status: { $ne: 'active' } }).select('employeeId').lean()).map(trainer => String(trainer.employeeId)),
    authoritativeDates,
    sheetName: 'Trainer Attendance from July 13',
    dateGroupSize: DAILY_FIELDS.length,
    frozenRows: 2,
    frozenColumns: 2,
    startMonth: monthKeys[0],
    endMonth: monthKeys[monthKeys.length - 1],
    rows: [dateHeader, fieldHeader, ...activeExportRows],
  };
};
