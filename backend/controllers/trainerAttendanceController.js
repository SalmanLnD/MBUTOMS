import Trainer from '../models/Trainer.js';
import TrainerDailyAttendance from '../models/TrainerDailyAttendance.js';
import Leave from '../models/Leave.js';
import {
  clampAttendanceMonthToTrackingStart,
  formatAttendanceMonthKey,
  getAttendanceCalendarDates,
  getAttendanceMonthRange,
  getAttendanceWeekdayName,
  isAttendanceWeekendDate,
  isAttendanceSundayDate,
  normalizeAttendanceDate,
  parseAttendanceMonthParam,
  toAttendanceDateKey,
  TRAINER_ATTENDANCE_TRACKING_START,
} from '../utils/attendanceDates.js';
import { getAttendanceToday } from '../utils/attendanceTracking.js';
import { computeClassHandlingHoursBatch } from '../utils/trainerClassHoursBatch.js';
import {
  buildAttendanceGridCacheKey,
  clearAttendanceGridCache,
  getCachedAttendanceGrid,
  setCachedAttendanceGrid,
} from '../utils/attendanceGridCache.js';
import {
  applyItOifAttendanceRules,
  allowsManualClassHandlingHours,
  OIF_NUMBER_MAX_LENGTH,
  countsAsOifDay,
  isItOif,
  resolveDefaultNoClassOif,
  resolveMockPrepHoursForOif,
} from '../utils/attendanceOifRules.js';
import { getHiddenRosterTrainerIds } from '../utils/rosterFilter.js';
import { buildActiveAttendanceFilter, buildSelfExitAttendanceClause, isAfterTrainerLastWorkingDay, isThroughTrainerLastWorkingDay, isBeforeTrainerJoiningDate } from '../utils/trainerEmployment.js';
import { getLeaveOverlapFilter, isDateWithinLeave } from '../utils/leaveDateRange.js';
import {
  getCancellationMapForRange,
  hasUncancelledClassOnDate,
} from '../utils/leaveAffectedClasses.js';
import {
  getLeaveWeekdayScheduleIds,
  isFullDayLeave,
} from '../utils/leaveScope.js';
import { SPECIAL_CLASS_FIELDS } from '../utils/specialClass.js';
import Schedule from '../models/Schedule.js';
import { resolveTrainerScheduleCodes } from '../utils/trainerMappings.js';
import {
  applyOwnershipFloor,
  applyOwnershipFloorsToTrainerSchedules,
  inheritedOwnershipFloorKey,
  inheritedOwnershipFloorsByTrainer,
} from '../utils/trainerTimetableOwnership.js';
import {
  attendanceTypeUsesOifNumber,
  canEditFutureLeaveAttendance,
  formatTrainerAttendanceOifDisplay,
  isLeaveAttendanceType,
  resolveApprovedLeaveAttendanceType,
  TRAINER_ATTENDANCE_TYPES,
} from '../utils/trainerAttendanceTypes.js';
import { isValidFoodAllowance } from '../utils/foodAllowanceTypes.js';
import { isTrainerLikeRole, ROLES } from '../utils/roles.js';
import OfficialHoliday from '../models/OfficialHoliday.js';
import {
  loadOfficialHolidayMap,
  resolveOfficialHolidayAttendance,
  isWorkedOfficialHoliday,
} from '../utils/officialHolidays.js';
import {
  consumeCompOffForAttendance,
  releaseCompOffForAttendance,
} from '../utils/compOffService.js';
import {
  buildOtherBaseAttendanceCell,
  filterTrainersForBulkReplacementWindows,
  isBulkReplacementOnlyTrainer,
  isDateInsideReplacementWindow,
  loadBulkReplacementAttendanceWindows,
} from '../utils/bulkReplacementAttendance.js';
import { escapeRegex } from '../utils/regex.js';

const buildLogMap = (logs) => {
  const map = new Map();
  logs.forEach((log) => {
    map.set(`${log.trainer.toString()}|${toAttendanceDateKey(log.date)}`, log);
  });
  return map;
};

const buildRowTotals = (days, dateKeys) => {
  let mockPrepHours = 0;
  let classHandlingHours = 0;
  let oifDays = 0;
  let leaveDays = 0;
  let replacementRequiredDays = 0;

  dateKeys.forEach((dateKey) => {
    const cell = days[dateKey];
    if (!cell) return;
    mockPrepHours += Number(cell.mockPrepHours || 0);
    classHandlingHours += Number(cell.classHandlingHours || 0);
    if (countsAsOifDay(cell.oifNumber)) oifDays += 1;
    if (cell.isOnLeave) {
      leaveDays += 1;
      // Slot leaves never set isOnLeave; RRD is full-day leave with remaining classes.
      if (cell.isReplacementRequired) replacementRequiredDays += 1;
    }
  });

  return {
    mockPrepHours,
    classHandlingHours,
    oifDays,
    leaveDays,
    replacementRequiredDays,
    workingDays: dateKeys.length,
  };
};

export const buildTrainerAttendanceGridPayload = async ({
  month: requestedMonth,
  referenceDate = new Date(),
  semester = 'III',
  user,
  refresh = false,
} = {}) => {
  const today = getAttendanceToday();
  let { year, month } = parseAttendanceMonthParam(
    requestedMonth,
    referenceDate
  );
  ({ year, month } = clampAttendanceMonthToTrackingStart({ year, month }));

  const monthKey = formatAttendanceMonthKey(year, month);
  const cacheKey = buildAttendanceGridCacheKey(
    monthKey,
    semester,
    user,
    toAttendanceDateKey(today)
  );
  const bypassCache = refresh === true || refresh === '1' || refresh === 'true';

  if (!bypassCache) {
    const cached = getCachedAttendanceGrid(cacheKey);
    if (cached) {
      return cached;
    }
  }

  const { startDate: monthStart, endDate: monthEnd } = getAttendanceMonthRange(year, month);
  const rangeStart = monthStart < TRAINER_ATTENDANCE_TRACKING_START
    ? TRAINER_ATTENDANCE_TRACKING_START
    : monthStart;
  const rangeEnd = monthEnd;

  const dates = getAttendanceCalendarDates(rangeStart, rangeEnd);
  const editableDays = dates.filter((date) => date <= today).length;

  const trainerFilter = {};
  if (isTrainerLikeRole(user?.role)) {
    trainerFilter._id = user.trainer || { $in: [] };
  }

  const activeTrainerFilter = await buildActiveAttendanceFilter(trainerFilter);
  let finalTrainerFilter = activeTrainerFilter;
  if (user?.role === ROLES.ADMIN) {
    const hidden = await getHiddenRosterTrainerIds({ attendance: true });
    finalTrainerFilter = { $or: [
      activeTrainerFilter,
      {
        employmentStatus: { $in: ['resigned', 'relocated'] },
        resignationDate: { $gte: rangeStart },
        $or: [{ joiningDate: { $lte: rangeEnd } }, { joiningDate: null }],
        ...(hidden.length ? { _id: { $nin: hidden } } : {}),
      },
    ] };
  } else if (isTrainerLikeRole(user?.role) && user?.trainer) {
    const hidden = await getHiddenRosterTrainerIds({ attendance: true });
    const selfExitClause = buildSelfExitAttendanceClause({
      trainerId: user.trainer,
      monthKey,
      rangeStart,
      rangeEnd,
      hiddenIds: hidden,
    });
    if (selfExitClause) {
      finalTrainerFilter = { $or: [activeTrainerFilter, selfExitClause] };
    }
  }

  const trainersRaw = await Trainer.find(finalTrainerFilter)
    .select('name employeeId status directoryReactivatedAt scheduleTrainerCodes employmentStatus resignationDate includeInAttendanceUntilMonth joiningDate createdAsBulkReplacement replacementAttendanceFrom replacementAttendanceTo')
    .sort({ name: 1 })
    .lean();

  const replacementWindows = await loadBulkReplacementAttendanceWindows();
  const trainers = filterTrainersForBulkReplacementWindows({
    trainers: trainersRaw,
    windows: replacementWindows,
    rangeStart,
    rangeEnd,
  });

  const trainerIds = trainers.map((trainer) => trainer._id);
  const dateKeys = dates.map(toAttendanceDateKey);
  const codesByTrainer = new Map(
    trainers.map((trainer) => [trainer._id.toString(), resolveTrainerScheduleCodes(trainer)])
  );
  const allScheduleCodes = [...new Set([...codesByTrainer.values()].flat())];

  const [logs, classHoursCache, leaveApplications, schedules, holidayMap, cancellationMap] = await Promise.all([
    trainerIds.length
      ? TrainerDailyAttendance.find({
        trainer: { $in: trainerIds },
        date: { $gte: rangeStart, $lte: monthEnd },
      }).lean()
      : [],
    // Pass null semester so class handling hours cover every semester a
    // trainer teaches (e.g. LRRE runs in semester V while the grid defaults to III).
    computeClassHandlingHoursBatch(trainerIds, dates, null, trainers),
    trainerIds.length
      ? Leave.find({
        trainer: { $in: trainerIds },
        status: { $in: ['pending', 'approved'] },
        ...getLeaveOverlapFilter(rangeStart, rangeEnd),
      })
        .select('trainer startDate endDate reason requestType scope affectedSchedules status')
        .lean()
      : [],
    allScheduleCodes.length
      ? Schedule.find({ trainerCode: { $in: allScheduleCodes } })
        .select(`_id trainerCode day ${SPECIAL_CLASS_FIELDS}`)
        .lean()
      : [],
    loadOfficialHolidayMap(rangeStart, rangeEnd),
    getCancellationMapForRange(rangeStart, rangeEnd, { includeSubjectDates: true }),
  ]);

  const schedulesByCode = new Map();
  schedules.forEach((schedule) => {
    if (!schedulesByCode.has(schedule.trainerCode)) {
      schedulesByCode.set(schedule.trainerCode, []);
    }
    schedulesByCode.get(schedule.trainerCode).push(schedule);
  });

  const schedulesByTrainer = new Map();
  trainers.forEach((trainer) => {
    const trainerId = trainer._id.toString();
    const trainerSchedules = (codesByTrainer.get(trainerId) || [])
      .flatMap((code) => schedulesByCode.get(code) || []);
    schedulesByTrainer.set(trainerId, trainerSchedules);
  });
  const ownershipFloors = await inheritedOwnershipFloorsByTrainer(trainerIds);
  applyOwnershipFloorsToTrainerSchedules(schedulesByTrainer, ownershipFloors);

  const logMap = buildLogMap(logs);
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

  const rows = trainers.map((trainer) => {
    const days = {};
    const trainerId = trainer._id.toString();
    const trainerSchedules = schedulesByTrainer.get(trainerId) || [];

    dates.forEach((date) => {
      const dateKey = toAttendanceDateKey(date);
      const cacheKey = `${trainer._id}|${dateKey}`;
      const log = logMap.get(cacheKey);
      const isOnLeave = fullDayLeaveKeys.has(cacheKey);
      const replacementWindow = replacementWindows.get(trainerId);
      if (
        isBulkReplacementOnlyTrainer(trainer, replacementWindows)
        && replacementWindow
        && !isDateInsideReplacementWindow(replacementWindow, date)
      ) {
        days[dateKey] = buildOtherBaseAttendanceCell({
          date,
          today,
          logId: log?._id || null,
        });
        return;
      }
      if (isAfterTrainerLastWorkingDay(trainer, date)) {
        days[dateKey] = {
          id: log?._id || null,
          attendanceType: TRAINER_ATTENDANCE_TYPES.EXIT,
          oifNumber: '',
          oifDisplay: formatTrainerAttendanceOifDisplay(TRAINER_ATTENDANCE_TYPES.EXIT, ''),
          foodAllowance: log?.foodAllowance || '',
          mockPrepHours: 0,
          classHandlingHours: 0,
          isOnLeave: true,
          isDefaultWeekOff: false,
          isSundayWeekOff: false,
          classHoursEditable: false,
          isReplacementRequired: false,
          isFuture: date > today,
          isAutoExit: true,
        };
        return;
      }
      if (isBeforeTrainerJoiningDate(trainer, date)) {
        days[dateKey] = {
          id: log?._id || null,
          attendanceType: TRAINER_ATTENDANCE_TYPES.OIF,
          oifNumber: '',
          oifDisplay: formatTrainerAttendanceOifDisplay(TRAINER_ATTENDANCE_TYPES.OIF, ''),
          foodAllowance: '',
          mockPrepHours: 0,
          classHandlingHours: 0,
          isOnLeave: false,
          isDefaultWeekOff: false,
          isSundayWeekOff: false,
          classHoursEditable: false,
          isReplacementRequired: false,
          isFuture: date > today,
          isBeforeJoin: true,
        };
        return;
      }
      const isHoliday = holidayMap.has(dateKey);
      if (isHoliday && !breakDateKeys.has(cacheKey) && !(isOnLeave && isAttendanceSundayDate(date))) {
        const resolved = resolveOfficialHolidayAttendance(log);
        const attendanceType = resolved.attendanceType;
        const isNonWorking = resolved.isNonWorking;
        const oifNumber = attendanceTypeUsesOifNumber(attendanceType)
          ? (log?.oifNumber || '')
          : '';
        const classHoursEditable = !isNonWorking && (log?.oifEntryMode === 'other' || allowsManualClassHandlingHours(oifNumber));
        let mockPrepHours = 0;
        let classHandlingHours = 0;
        if (!isNonWorking && classHoursEditable) {
          mockPrepHours = resolveMockPrepHoursForOif(oifNumber, log?.mockPrepHours ?? 0);
          classHandlingHours = log?.classHandlingHours != null
            ? Number(log.classHandlingHours)
            : 0;
        } else if (!isNonWorking) {
          const applied = applyItOifAttendanceRules({
            oifNumber,
            mockPrepHours: log?.mockPrepHours ?? 0,
            classHandlingHours: classHoursCache.get(cacheKey) ?? 0,
          });
          mockPrepHours = applied.mockPrepHours;
          classHandlingHours = applied.classHandlingHours;
        }
        days[dateKey] = {
          id: log?._id || null,
          attendanceType,
          oifNumber,
          oifDisplay: formatTrainerAttendanceOifDisplay(attendanceType, oifNumber),
          foodAllowance: isNonWorking ? '' : (log?.foodAllowance || ''),
          mockPrepHours,
          classHandlingHours,
          classHoursEditable,
          isOnLeave: false,
          isOfficialHoliday: true,
          isDefaultHoliday: !isWorkedOfficialHoliday(log),
          isHolidayOff: isNonWorking,
          isDefaultWeekOff: false,
          isSundayWeekOff: false,
          isReplacementRequired: false,
          isFuture: date > today,
        };
        return;
      }
      if (isOnLeave) {
        const replacementRequired = hasUncancelledClassOnDate(trainerSchedules, dateKey, getAttendanceWeekdayName(date), cancellationMap);
        const attendanceType = breakDateKeys.has(cacheKey) ? TRAINER_ATTENDANCE_TYPES.BREAK
          : resolveApprovedLeaveAttendanceType(isAttendanceSundayDate(date), log?.attendanceType, replacementRequired);
        const leaveOifNumber = attendanceTypeUsesOifNumber(attendanceType)
          ? (log?.oifNumber || '')
          : '';
        days[dateKey] = {
          id: log?._id || null,
          attendanceType,
          oifNumber: leaveOifNumber,
          oifDisplay: formatTrainerAttendanceOifDisplay(attendanceType, leaveOifNumber),
          foodAllowance: log?.foodAllowance || '',
          mockPrepHours: 0,
          classHandlingHours: 0,
          isOnLeave: true,
          isDefaultWeekOff: false,
          isSundayWeekOff: false,
          classHoursEditable: false,
          // RRD only when that leave day still has uncancelled classes.
          isReplacementRequired: replacementRequired,
          isFuture: date > today,
        };
        return;
      }
      const isSunday = isAttendanceSundayDate(date);
      const hasSavedLog = Boolean(log);
      const defaultWeekOff = isSunday && !hasSavedLog;
      const attendanceType = defaultWeekOff
        ? TRAINER_ATTENDANCE_TYPES.WEEK_OFF
        : (log?.attendanceType || TRAINER_ATTENDANCE_TYPES.OIF);
      const sundayNonWorking = isSunday
        && attendanceType !== TRAINER_ATTENDANCE_TYPES.OIF
        && isLeaveAttendanceType(attendanceType);
      const timetableClassHours = classHoursCache.get(cacheKey) ?? 0;
      let oifNumber = log?.oifNumber || '';
      if (
        !defaultWeekOff
        && !sundayNonWorking
        && attendanceType === TRAINER_ATTENDANCE_TYPES.OIF
      ) {
        oifNumber = resolveDefaultNoClassOif({
          employeeId: trainer.employeeId,
          oifNumber,
          classHandlingHours: timetableClassHours,
          date,
          hasLeaveApplication: leaveApplicationKeys.has(cacheKey),
        });
      }
      const classHoursEditable = !defaultWeekOff
        && !isItOif(oifNumber)
        && !sundayNonWorking
        && (log?.oifEntryMode === 'other' || allowsManualClassHandlingHours(oifNumber));

      let mockPrepHours = 0;
      let classHandlingHours = 0;
      if (defaultWeekOff || sundayNonWorking) {
        mockPrepHours = 0;
        classHandlingHours = 0;
      } else if (classHoursEditable) {
        mockPrepHours = resolveMockPrepHoursForOif(oifNumber, log?.mockPrepHours ?? 0);
        classHandlingHours = log?.classHandlingHours != null
          ? Number(log.classHandlingHours)
          : 0;
      } else {
        const resolved = applyItOifAttendanceRules({
          oifNumber,
          mockPrepHours: log?.mockPrepHours ?? 0,
          classHandlingHours: timetableClassHours,
        });
        mockPrepHours = resolved.mockPrepHours;
        classHandlingHours = resolved.classHandlingHours;
      }

      days[dateKey] = {
        id: log?._id || null,
        attendanceType,
        oifNumber: (defaultWeekOff || sundayNonWorking) && !attendanceTypeUsesOifNumber(attendanceType)
          ? ''
          : oifNumber,
        oifDisplay: formatTrainerAttendanceOifDisplay(attendanceType, oifNumber),
        foodAllowance: defaultWeekOff ? '' : (log?.foodAllowance || ''),
        mockPrepHours,
        classHandlingHours,
        classHoursEditable,
        isOnLeave: false,
        isDefaultWeekOff: defaultWeekOff,
        isSundayWeekOff: defaultWeekOff || sundayNonWorking,
        isReplacementRequired: false,
        isFuture: date > today,
      };
    });

    if (user?.role === ROLES.ADMIN) {
      dates.forEach((date) => {
        const cell = days[toAttendanceDateKey(date)];
        if (cell && !cell.isAutoExit && !cell.isBeforeJoin && isThroughTrainerLastWorkingDay(trainer, date)) {
          cell.canEditThroughLastWorkingDay = true;
        }
      });
    }

    return {
      trainer: {
        _id: trainer._id,
        name: trainer.name,
        employeeId: trainer.employeeId,
      },
      days,
      totals: buildRowTotals(days, dateKeys),
    };
  });

  const payload = {
    month: monthKey,
    monthLabel: new Date(year, month - 1, 1).toLocaleDateString('en-IN', {
      month: 'long',
      year: 'numeric',
    }),
    trackingStart: toAttendanceDateKey(TRAINER_ATTENDANCE_TRACKING_START),
    startDate: rangeStart,
    endDate: rangeEnd,
    workingDays: dates.length,
    editableDays,
    dates: dates.map((date) => {
      const key = toAttendanceDateKey(date);
      return {
        key,
        label: date.toLocaleDateString('en-IN', {
          timeZone: 'Asia/Kolkata',
          weekday: 'short',
          day: '2-digit',
        }),
        isFuture: date > today,
        isWeekend: isAttendanceWeekendDate(date),
        isSunday: isAttendanceSundayDate(date),
        isHoliday: holidayMap.has(key),
        holidayName: holidayMap.get(key) || '',
      };
    }),
    rows,
  };

  setCachedAttendanceGrid(cacheKey, payload);
  return payload;
};

export const getTrainerAttendanceGrid = async (req, res) => {
  const payload = await buildTrainerAttendanceGridPayload({
    month: req.query.month,
    referenceDate: req.query.referenceDate,
    semester: req.query.semester || 'III',
    user: req.user,
    refresh: req.query.refresh,
  });
  res.json(payload);
};

export const upsertTrainerDailyAttendance = async (req, res) => {
  const {
    trainer,
    date,
    attendanceType,
    oifNumber,
    mockPrepHours,
    classHandlingHours: classHandlingHoursInput,
    foodAllowance,
  } = req.body;

  if (!trainer || !date) {
    return res.status(400).json({ message: 'Trainer and date are required' });
  }

  if (isTrainerLikeRole(req.user.role)) {
    return res.status(403).json({ message: 'Not authorized to update trainer attendance' });
  }

  const trainerRecord = await Trainer.findById(trainer)
    .select('joiningDate employmentStatus resignationDate employeeId scheduleTrainerCodes createdAsBulkReplacement subjects')
    .lean();
  if (!trainerRecord) {
    return res.status(404).json({ message: 'Trainer not found' });
  }

  const day = normalizeAttendanceDate(date);
  const today = getAttendanceToday();

  const replacementWindows = await loadBulkReplacementAttendanceWindows();
  const replacementWindow = replacementWindows.get(trainerRecord._id.toString());
  if (
    isBulkReplacementOnlyTrainer(trainerRecord, replacementWindows)
    && replacementWindow
    && !isDateInsideReplacementWindow(replacementWindow, day)
  ) {
    return res.status(400).json({
      message: 'Attendance for this bulk replacement trainer can only be recorded within their replacement date range.',
    });
  }

  if (isBeforeTrainerJoiningDate(trainerRecord, day)) {
    return res.status(400).json({
      message: 'Attendance cannot be recorded before the trainer joining date.',
    });
  }

  if (isAfterTrainerLastWorkingDay(trainerRecord, day)) {
    return res.status(400).json({ message: 'Attendance cannot be recorded after the last working day.' });
  }

  if (day < TRAINER_ATTENDANCE_TRACKING_START) {
    return res.status(400).json({
      message: 'Attendance tracking starts from 1 July 2026.',
    });
  }

  const approvedLeaves = await Leave.find({
    trainer,
    status: 'approved',
    ...getLeaveOverlapFilter(day),
  })
    .select('startDate endDate reason requestType scope affectedSchedules')
    .lean();

  let isOnFullDayLeave = false;
  let isOnBreak = false;
  if (approvedLeaves.length) {
    const trainerDoc = trainerRecord;
    const trainerSchedules = trainerDoc
      ? await Schedule.find({
        trainerCode: { $in: resolveTrainerScheduleCodes(trainerDoc) },
      })
        .select(`_id day ${SPECIAL_CLASS_FIELDS}`)
        .lean()
      : [];
    applyOwnershipFloor(trainerSchedules, await inheritedOwnershipFloorKey(trainer));

    isOnFullDayLeave = approvedLeaves.some((leave) => {
      if (!isDateWithinLeave(day, leave)) return false;
      const dayScheduleIds = getLeaveWeekdayScheduleIds(leave, trainerSchedules);
      return isFullDayLeave(leave, { dayScheduleIds });
    });
    isOnBreak = approvedLeaves.some(leave => leave.requestType === 'break' && isDateWithinLeave(day, leave)
      && isFullDayLeave(leave, { dayScheduleIds: getLeaveWeekdayScheduleIds(leave, trainerSchedules) }));
  }

  const canEditThroughLastWorkingDay = req.user.role === ROLES.ADMIN
    && isThroughTrainerLastWorkingDay(trainerRecord, day);
  if (day > today && !canEditThroughLastWorkingDay && !canEditFutureLeaveAttendance({
    role: req.user.role,
    isOnFullDayLeave,
  })) {
    return res.status(400).json({
      message: 'Only admins can set leave types for future approved full-day leave.',
    });
  }

  const parsedMockHours = mockPrepHours === '' || mockPrepHours === null || mockPrepHours === undefined
    ? 0
    : Number(mockPrepHours);

  if (Number.isNaN(parsedMockHours) || parsedMockHours < 0) {
    return res.status(400).json({ message: 'Mock or preparation hours must be a valid number' });
  }

  const resolvedFoodAllowance = String(foodAllowance || '').trim();
  if (!isValidFoodAllowance(resolvedFoodAllowance)) {
    return res.status(400).json({ message: 'Select a valid food allowance.' });
  }

  const trimmedOif = oifNumber?.trim() || '';
  // One cell can hold several OIF codes, for example CT27006/CA26907.
  if (trimmedOif.length > OIF_NUMBER_MAX_LENGTH) {
    return res.status(400).json({ message: `OIF number must be ${OIF_NUMBER_MAX_LENGTH} characters or fewer` });
  }

  const isSunday = isAttendanceSundayDate(day);
  const isOfficialHoliday = Boolean(await OfficialHoliday.exists({ date: day }));
  const requestedType = String(attendanceType || '').trim();
  let resolvedAttendanceType;
  let isNonWorkingDay = false;

  if (isOnBreak) {
    resolvedAttendanceType = TRAINER_ATTENDANCE_TYPES.BREAK;
    isNonWorkingDay = true;
  } else if (isOfficialHoliday && !(isOnFullDayLeave && isSunday)) {
    if (!requestedType || requestedType === TRAINER_ATTENDANCE_TYPES.HOLIDAY) {
      resolvedAttendanceType = TRAINER_ATTENDANCE_TYPES.HOLIDAY;
      isNonWorkingDay = true;
    } else if (
      requestedType === TRAINER_ATTENDANCE_TYPES.OIF
      || requestedType === TRAINER_ATTENDANCE_TYPES.HOLIDAY_OIF
    ) {
      resolvedAttendanceType = requestedType;
      isNonWorkingDay = false;
    } else {
      return res.status(400).json({ message: 'Select a valid holiday attendance type.' });
    }
  } else if (isOnFullDayLeave) {
    if (!isLeaveAttendanceType(requestedType || TRAINER_ATTENDANCE_TYPES.LEAVE)) {
      return res.status(400).json({ message: 'Select a valid leave type.' });
    }
    resolvedAttendanceType = resolveApprovedLeaveAttendanceType(isSunday, requestedType);
    isNonWorkingDay = true;
  } else if (isSunday) {
    if (!requestedType || requestedType === TRAINER_ATTENDANCE_TYPES.WEEK_OFF) {
      resolvedAttendanceType = TRAINER_ATTENDANCE_TYPES.WEEK_OFF;
      isNonWorkingDay = true;
    } else if (requestedType === TRAINER_ATTENDANCE_TYPES.OIF) {
      resolvedAttendanceType = TRAINER_ATTENDANCE_TYPES.OIF;
      isNonWorkingDay = false;
    } else if (isLeaveAttendanceType(requestedType)) {
      resolvedAttendanceType = requestedType;
      isNonWorkingDay = true;
    } else {
      return res.status(400).json({ message: 'Select a valid attendance type.' });
    }
  } else {
    resolvedAttendanceType = TRAINER_ATTENDANCE_TYPES.OIF;
    isNonWorkingDay = false;
  }

  const existingRecord = await TrainerDailyAttendance.findOne({ trainer, date: day })
    .select('attendanceType oifEntryMode')
    .lean();
  const previousType = existingRecord?.attendanceType || null;

  try {
    if (
      previousType === TRAINER_ATTENDANCE_TYPES.COMP_OFF
      && resolvedAttendanceType !== TRAINER_ATTENDANCE_TYPES.COMP_OFF
    ) {
      await releaseCompOffForAttendance({ trainerId: trainer, attendanceDate: day });
    }
    if (
      resolvedAttendanceType === TRAINER_ATTENDANCE_TYPES.COMP_OFF
      && previousType !== TRAINER_ATTENDANCE_TYPES.COMP_OFF
    ) {
      await consumeCompOffForAttendance({ trainerId: trainer, attendanceDate: day });
    }
  } catch (error) {
    if (error.code === 'INSUFFICIENT_COMP_OFF') {
      return res.status(400).json({
        message: error.message,
        code: error.code,
        availableBalance: error.availableBalance,
        revertTo: TRAINER_ATTENDANCE_TYPES.LEAVE,
      });
    }
    return res.status(error.statusCode || 500).json({ message: error.message });
  }

  const finalOifNumber = attendanceTypeUsesOifNumber(resolvedAttendanceType)
    ? trimmedOif
    : '';
  const finalMockHours = isNonWorkingDay
    ? 0
    : resolveMockPrepHoursForOif(finalOifNumber, parsedMockHours);

  const classHoursEditable = !isNonWorkingDay && allowsManualClassHandlingHours(finalOifNumber);
  let storedClassHandlingHours = null;
  let classHandlingHours = 0;

  if (isNonWorkingDay || isItOif(finalOifNumber)) {
    storedClassHandlingHours = null;
    classHandlingHours = 0;
  } else if (classHoursEditable) {
    const parsedClassHours = classHandlingHoursInput === ''
      || classHandlingHoursInput === null
      || classHandlingHoursInput === undefined
      ? 0
      : Number(classHandlingHoursInput);
    if (Number.isNaN(parsedClassHours) || parsedClassHours < 0) {
      return res.status(400).json({ message: 'Class handling hours must be a valid number' });
    }
    storedClassHandlingHours = parsedClassHours;
    classHandlingHours = parsedClassHours;
  } else {
    storedClassHandlingHours = null;
    const classHoursCache = await computeClassHandlingHoursBatch(
      [trainer],
      [day],
      null
    );
    classHandlingHours = classHoursCache.get(`${trainer.toString()}|${toAttendanceDateKey(day)}`) ?? 0;
  }

  const record = await TrainerDailyAttendance.findOneAndUpdate(
    { trainer, date: day },
    {
      $set: {
        trainer,
        date: day,
        attendanceType: resolvedAttendanceType,
        oifNumber: finalOifNumber,
        oifEntryMode: isItOif(finalOifNumber)
          ? 'it'
          : existingRecord?.oifEntryMode === 'it' ? null : existingRecord?.oifEntryMode,
        mockPrepHours: finalMockHours,
        classHandlingHours: storedClassHandlingHours,
        foodAllowance: resolvedFoodAllowance,
        markedBy: req.user._id,
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );

  clearAttendanceGridCache();

  const resolved = isNonWorkingDay
    ? { mockPrepHours: 0, classHandlingHours: 0 }
    : applyItOifAttendanceRules({
      oifNumber: record.oifNumber,
      mockPrepHours: record.mockPrepHours,
      classHandlingHours,
    });

  res.json({
    id: record._id,
    trainer,
    date: toAttendanceDateKey(day),
    attendanceType: record.attendanceType,
    oifNumber: record.oifNumber,
    oifDisplay: formatTrainerAttendanceOifDisplay(record.attendanceType, record.oifNumber),
    foodAllowance: record.foodAllowance || '',
    mockPrepHours: resolved.mockPrepHours,
    classHandlingHours: resolved.classHandlingHours,
    classHoursEditable,
    isOnLeave: isOnBreak || (isOnFullDayLeave && !isOfficialHoliday),
    isOfficialHoliday,
    isHolidayOff: isOfficialHoliday && isNonWorkingDay,
    isSundayWeekOff: isSunday && isNonWorkingDay && !isOnFullDayLeave && !isOfficialHoliday,
    isDefaultWeekOff: false,
  });
};

export const getTrainerPunchInLogs = async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 20));
  const skip = (page - 1) * limit;

  const filter = {
    punchInAt: { $exists: true, $ne: null },
  };

  if (isTrainerLikeRole(req.user.role)) {
    if (!req.user.trainer) {
      return res.json({
        logs: [],
        pagination: { page, limit, total: 0, pages: 0 },
      });
    }
    filter.trainer = req.user.trainer;
  } else if (req.query.trainer) {
    filter.trainer = req.query.trainer;
  }

  if (req.query.source && ['whatsapp', 'manual', 'toms_camera'].includes(req.query.source)) {
    filter.punchInSource = req.query.source;
  }

  if (req.query.from || req.query.to) {
    // Filter by attendance calendar day (IST), not punchInAt UTC walls.
    if (req.query.from) {
      filter.date = { ...filter.date, $gte: normalizeAttendanceDate(req.query.from) };
    }
    if (req.query.to) {
      filter.date = { ...filter.date, $lte: normalizeAttendanceDate(req.query.to) };
    }
  }

  if (req.query.search && !isTrainerLikeRole(req.user.role)) {
    const search = String(req.query.search).trim();
    if (search) {
      const escaped = escapeRegex(search);
      const matchingTrainers = await Trainer.find({
        $or: [
          { name: { $regex: escaped, $options: 'i' } },
          { employeeId: { $regex: escaped, $options: 'i' } },
        ],
      })
        .select('_id')
        .lean();
      const trainerIds = matchingTrainers.map((t) => t._id);
      if (trainerIds.length === 0) {
        return res.json({
          logs: [],
          pagination: { page, limit, total: 0, pages: 0 },
        });
      }
      if (filter.trainer) {
        const allowed = trainerIds.some((id) => id.toString() === filter.trainer.toString());
        if (!allowed) {
          return res.json({
            logs: [],
            pagination: { page, limit, total: 0, pages: 0 },
          });
        }
      } else {
        filter.trainer = { $in: trainerIds };
      }
    }
  }

  const [records, total] = await Promise.all([
    TrainerDailyAttendance.find(filter)
      .populate({
        path: 'trainer',
        select: 'name employeeId department',
        populate: { path: 'department', select: 'name code' },
      })
      .sort({ punchInAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    TrainerDailyAttendance.countDocuments(filter),
  ]);

  const logs = records.map((record) => ({
    id: record._id,
    trainer: record.trainer
      ? {
          _id: record.trainer._id,
          name: record.trainer.name,
          employeeId: record.trainer.employeeId,
          department: record.trainer.department,
        }
      : null,
    date: toAttendanceDateKey(record.date),
    oifNumber: record.oifNumber || '',
    punchInAt: record.punchInAt,
    punchInSource: record.punchInSource || 'manual',
    punchInRawPhone: record.punchInRawPhone || '',
    punchInImageUrl: record.punchInImageUrl || '',
    mockPrepHours: record.mockPrepHours ?? 0,
    recordedAt: record.createdAt,
    updatedAt: record.updatedAt,
  }));

  res.json({
    logs,
    pagination: {
      page,
      limit,
      total,
      pages: Math.ceil(total / limit) || 0,
    },
  });
};

export const deleteTrainerPunchInLog = async (req, res) => {
  const record = await TrainerDailyAttendance.findById(req.params.id);
  if (!record) {
    return res.status(404).json({ message: 'Punch-in log not found' });
  }
  if (!record.punchInAt) {
    return res.status(400).json({ message: 'This attendance entry has no punch-in to remove' });
  }

  await record.deleteOne();

  clearAttendanceGridCache();

  res.json({ message: 'Punch-in log and attendance removed' });
};
