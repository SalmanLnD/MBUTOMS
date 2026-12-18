import { memo, Fragment, useMemo } from 'react';
import {
  attendanceTypeUsesOifNumber,
  formatTrainerAttendanceOifDisplay,
  isLeaveAttendanceType,
  LEAVE_TYPE_OPTIONS,
  OIF_NUMBER_MAX_LENGTH,
  TRAINER_ATTENDANCE_TYPES,
} from '../utils/trainerAttendanceTypes.js';
import { FOOD_ALLOWANCE_OPTIONS } from '../utils/foodAllowanceTypes.js';
import StyledSelect from './StyledSelect.jsx';

const TrainerAttendanceRow = memo(({
  row,
  dates,
  canEditTrainer,
  canEditFutureLeave,
  savingDateKeys = '',
  onUpdateCell,
  onSave,
}) => {
  const savingDates = useMemo(() => new Set(savingDateKeys.split(',')), [savingDateKeys]);
  return (
  <tr>
    <th scope="row" className="trainer-attendance-sticky-col">
      <div className="fw-semibold">{row.trainer.name}</div>
      <small className="text-muted">{row.trainer.employeeId}</small>
    </th>
    {dates.map((date) => {
      const cell = row.days[date.key] || {
        oifNumber: '',
        mockPrepHours: 0,
        classHandlingHours: 0,
        foodAllowance: '',
        attendanceType: date.isHoliday
          ? TRAINER_ATTENDANCE_TYPES.HOLIDAY
          : date.isSunday
            ? TRAINER_ATTENDANCE_TYPES.WEEK_OFF
            : TRAINER_ATTENDANCE_TYPES.OIF,
      };
      const isOfficialHoliday = Boolean(date.isHoliday || cell.isOfficialHoliday);
      const canEditCell = canEditTrainer(row.trainer._id) && !cell.isAutoExit && !cell.isBeforeJoin && (
        !date.isFuture || cell.canEditThroughLastWorkingDay || (cell.isOnLeave && canEditFutureLeave)
      );
      const sundayNonWorking = Boolean(
        date.isSunday
        && !isOfficialHoliday
        && !cell.isOnLeave
        && cell.attendanceType !== TRAINER_ATTENDANCE_TYPES.OIF
        && (
          cell.isDefaultWeekOff
          || cell.isSundayWeekOff
          || isLeaveAttendanceType(cell.attendanceType)
          || !cell.attendanceType
        )
      );
      const holidayNonWorking = Boolean(
        isOfficialHoliday
        && !cell.isOnLeave
        && cell.attendanceType !== TRAINER_ATTENDANCE_TYPES.OIF
        && cell.attendanceType !== TRAINER_ATTENDANCE_TYPES.HOLIDAY_OIF
        && (
          cell.isDefaultHoliday
          || cell.isHolidayOff
          || cell.attendanceType === TRAINER_ATTENDANCE_TYPES.HOLIDAY
          || !cell.attendanceType
        )
      );
      const isOtherBase = Boolean(
        cell.isOtherBase
        || cell.attendanceType === TRAINER_ATTENDANCE_TYPES.OTHER_BASE
      );
      const treatAsNonWorking = Boolean(
        cell.isOnLeave || sundayNonWorking || holidayNonWorking || isOtherBase
      );
      const showTypeSelect = Boolean(cell.isOnLeave || date.isSunday || isOfficialHoliday);
      const sundayPresentMode = Boolean(
        date.isSunday
        && !isOfficialHoliday
        && !cell.isOnLeave
        && cell.attendanceType === TRAINER_ATTENDANCE_TYPES.OIF
      );
      const holidayPresentMode = Boolean(
        isOfficialHoliday
        && !cell.isOnLeave
        && (
          cell.attendanceType === TRAINER_ATTENDANCE_TYPES.OIF
          || cell.attendanceType === TRAINER_ATTENDANCE_TYPES.HOLIDAY_OIF
        )
      );
      const editable = canEditCell && !treatAsNonWorking;
      const leaveTypeUsesOif = attendanceTypeUsesOifNumber(cell.attendanceType);
      const showOifInput = leaveTypeUsesOif || sundayPresentMode || holidayPresentMode;
      const oifSheetValue = formatTrainerAttendanceOifDisplay(
        cell.attendanceType,
        cell.oifNumber
      );
      const isSaving = savingDates.has(date.key);
      const futureClass = date.isFuture ? 'trainer-attendance-future' : '';
      const weekendClass = !isOfficialHoliday && date.isWeekend ? 'trainer-attendance-weekend' : '';
      const holidayClass = isOfficialHoliday ? 'trainer-attendance-holiday' : '';
      const cellClass = [futureClass, weekendClass, holidayClass].filter(Boolean).join(' ');
      const typeSelectValue = cell.isOnLeave
        ? (cell.attendanceType || '')
        : isOfficialHoliday
          ? (cell.attendanceType || TRAINER_ATTENDANCE_TYPES.HOLIDAY)
          : (cell.attendanceType || TRAINER_ATTENDANCE_TYPES.WEEK_OFF);
      const leaveTypeOptions = cell.isOnLeave
        ? [
            { value: '', label: 'Leave type...' },
            ...LEAVE_TYPE_OPTIONS,
          ]
        : isOfficialHoliday
          ? [
              { value: TRAINER_ATTENDANCE_TYPES.HOLIDAY, label: 'Holiday' },
              { value: TRAINER_ATTENDANCE_TYPES.HOLIDAY_OIF, label: 'OIF Number - Holiday' },
              { value: TRAINER_ATTENDANCE_TYPES.OIF, label: 'OIF (Present)' },
            ]
          : [
              { value: TRAINER_ATTENDANCE_TYPES.OIF, label: 'OIF (Present)' },
              ...LEAVE_TYPE_OPTIONS,
            ];
      const typePlaceholder = cell.isOnLeave
        ? 'Leave type...'
        : isOfficialHoliday
          ? 'Holiday'
          : 'W.O';
      const typeAriaLabel = cell.isOnLeave
        ? 'Leave type'
        : isOfficialHoliday
          ? 'Holiday attendance type'
          : 'Sunday attendance type';
      const readOnlyTypeLabel = oifSheetValue
        || (isOfficialHoliday ? 'Holiday' : date.isSunday ? 'W.O' : '—');

      return (
        <Fragment key={`${row.trainer._id}-${date.key}`}>
          <td className={`trainer-attendance-oif-cell ${cellClass}`}>
            {isSaving && <span className="small text-muted" role="status">Saving…</span>}
            {showTypeSelect && !canEditCell ? (
              <div
                className="trainer-attendance-oif-sheet-value small fw-semibold"
                title={date.holidayName || undefined}
              >
                {readOnlyTypeLabel}
              </div>
            ) : showTypeSelect ? (
              <div className="trainer-attendance-leave-controls">
                <StyledSelect
                  size="sm"
                  className="toms-styled-select--table-cell"
                  value={typeSelectValue}
                  disabled={!canEditCell || isSaving}
                  onChange={(e) => {
                    const nextType = e.target.value;
                    onUpdateCell(row.trainer._id, date.key, 'attendanceType', nextType);
                    if (
                      nextType !== TRAINER_ATTENDANCE_TYPES.OIF
                      && !attendanceTypeUsesOifNumber(nextType)
                    ) {
                      onUpdateCell(row.trainer._id, date.key, 'oifNumber', '');
                      onUpdateCell(row.trainer._id, date.key, 'mockPrepHours', 0);
                    }
                    window.setTimeout(() => onSave(row.trainer._id, date.key), 0);
                  }}
                  placeholder={typePlaceholder}
                  aria-label={typeAriaLabel}
                  options={leaveTypeOptions}
                />
                {showOifInput && (
                  <>
                    {oifSheetValue && cell.attendanceType !== TRAINER_ATTENDANCE_TYPES.OIF && (
                      <div
                        className="trainer-attendance-oif-sheet-value small fw-semibold"
                        title="Value for Google Sheet OIF column"
                      >
                        {oifSheetValue}
                      </div>
                    )}
                    <input
                      type="text"
                      className="form-control form-control-sm trainer-attendance-oif-input"
                      value={cell.oifNumber || ''}
                      maxLength={OIF_NUMBER_MAX_LENGTH}
                      disabled={!canEditCell || isSaving}
                      onChange={(e) => onUpdateCell(
                        row.trainer._id,
                        date.key,
                        'oifNumber',
                        e.target.value
                      )}
                      onBlur={() => canEditCell && onSave(row.trainer._id, date.key)}
                      placeholder="OIF number"
                      aria-label="OIF number"
                    />
                  </>
                )}
                {!showOifInput && cell.attendanceType && oifSheetValue && (
                  <div
                    className="trainer-attendance-oif-sheet-value small fw-semibold"
                    title="Value for Google Sheet OIF column"
                  >
                    {oifSheetValue}
                  </div>
                )}
              </div>
            ) : isOtherBase ? (
              <div
                className="trainer-attendance-oif-sheet-value small fw-semibold"
                title="Outside bulk replacement working dates"
              >
                Other base
              </div>
            ) : (
              <input
                type="text"
                className="form-control form-control-sm trainer-attendance-oif-input"
                value={cell.oifNumber}
                maxLength={OIF_NUMBER_MAX_LENGTH}
                disabled={!editable || isSaving}
                onChange={(e) => onUpdateCell(row.trainer._id, date.key, 'oifNumber', e.target.value)}
                onBlur={() => editable && onSave(row.trainer._id, date.key)}
                placeholder="—"
                title="Separate multiple OIF numbers with /"
              />
            )}
          </td>
          <td className={`trainer-attendance-mock-cell ${cellClass}`}>
            <input
              type="number"
              min="0"
              step="0.5"
              className="form-control form-control-sm trainer-attendance-mock-input"
              value={cell.mockPrepHours}
              disabled={!editable || isSaving}
              onChange={(e) => onUpdateCell(row.trainer._id, date.key, 'mockPrepHours', e.target.value)}
              onBlur={() => editable && onSave(row.trainer._id, date.key)}
            />
          </td>
          <td className={`trainer-attendance-class-cell ${cellClass}`}>
            {cell.classHoursEditable && editable ? (
              <input
                type="number"
                min="0"
                step="0.5"
                className="form-control form-control-sm trainer-attendance-class-input"
                value={cell.classHandlingHours}
                disabled={isSaving}
                onChange={(e) => onUpdateCell(
                  row.trainer._id,
                  date.key,
                  'classHandlingHours',
                  e.target.value
                )}
                onBlur={() => onSave(row.trainer._id, date.key)}
                aria-label={`Class handling hours for ${date.label}`}
                title="Enter class hours for non-campus OIF"
              />
            ) : (
              <span className="trainer-attendance-class-value">
                {Number(cell.classHandlingHours || 0).toFixed(1)}
              </span>
            )}
          </td>
          <td className={`trainer-attendance-food-cell ${cellClass}`}>
            <StyledSelect
              size="sm"
              className="toms-styled-select--table-cell"
              value={cell.foodAllowance || ''}
              disabled={!canEditCell || isSaving || date.isFuture || isOtherBase || cell.isAutoExit}
              onChange={(e) => {
                onUpdateCell(
                  row.trainer._id,
                  date.key,
                  'foodAllowance',
                  e.target.value
                );
                window.setTimeout(() => onSave(row.trainer._id, date.key), 0);
              }}
              placeholder="None"
              aria-label={`Food allowance for ${date.label}`}
              options={[
                { value: '', label: 'None' },
                ...FOOD_ALLOWANCE_OPTIONS,
              ]}
            />
          </td>
        </Fragment>
      );
    })}
    <td className="trainer-attendance-totals-col">
      <div className="trainer-attendance-totals-cell">
        <div>
          <span className="text-muted">Mock</span>
          <strong>{Number(row.totals?.mockPrepHours || 0).toFixed(1)}</strong>
        </div>
        <div>
          <span className="text-muted">Class</span>
          <strong>{Number(row.totals?.classHandlingHours || 0).toFixed(1)}</strong>
        </div>
        <div>
          <span className="text-muted">OIF days</span>
          <strong>{row.totals?.oifDays || 0}</strong>
        </div>
        <div>
          <span className="text-muted">Leaves</span>
          <strong>{row.totals?.leaveDays || 0}</strong>
        </div>
        <div title="Replacement Required Days — full-day leave on a day the trainer had scheduled classes (slot leaves are excluded)">
          <span className="text-muted">RRD</span>
          <strong>{row.totals?.replacementRequiredDays || 0}</strong>
        </div>
      </div>
    </td>
  </tr>
  );
});

TrainerAttendanceRow.displayName = 'TrainerAttendanceRow';

export default TrainerAttendanceRow;
