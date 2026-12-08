import { calendarWeeks } from '../utils/trainerCalendarDates.js';
import { formatTrainerAttendanceOifDisplay } from '../utils/trainerAttendanceTypes.js';
import { FOOD_ALLOWANCE_OPTIONS } from '../utils/foodAllowanceTypes.js';
import '../styles/trainer-attendance-calendar.css';

const foodLabels = Object.fromEntries(FOOD_ALLOWANCE_OPTIONS.map(option => [option.value, option.label]));
const foodShortLabels = Object.fromEntries(FOOD_ALLOWANCE_OPTIONS.map(option => [option.value,
  option.label.split(', ').map(meal => meal[0]).join(' + ')]));
const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export default function TrainerAttendanceCalendar({ row, month, monthLabel, dates }) {
  if (!row) return null;
  const dateInfo = new Map(dates.map(date => [date.key, date]));
  const marked = dates.filter(date => !date.isFuture && row.days[date.key]?.foodAllowance).length;
  return <article className="attendance-calendar" aria-label={`${row.trainer.name} attendance calendar`}>
    <header className="attendance-calendar__heading">
      <div><h3>{monthLabel}</h3><p>{row.trainer.name} <span>Employee ID: {row.trainer.employeeId}</span></p></div>
      <span className="attendance-calendar__source">TOMS attendance</span>
    </header>
    <div className="attendance-calendar__scroll" tabIndex={0} role="region" aria-label="Monthly calendar, scroll horizontally on smaller screens">
      <table className="attendance-calendar__table">
        <caption className="visually-hidden">{monthLabel} attendance for {row.trainer.name}. Weeks start on Monday.</caption>
        <thead><tr>{weekdays.map(day => <th scope="col" key={day}>{day}</th>)}</tr></thead>
        <tbody>{calendarWeeks(month).map((week, index) => <tr key={index}>
          {week.map((key, column) => {
            if (!key) return <td className="attendance-calendar__empty" key={`empty-${column}`} />;
            const date = dateInfo.get(key);
            const cell = row.days[key];
            const future = date?.isFuture;
            const off = cell?.isDefaultWeekOff || cell?.isSundayWeekOff || cell?.isHolidayOff || ['week_off', 'holiday'].includes(cell?.attendanceType);
            const oif = cell && (cell.oifDisplay || formatTrainerAttendanceOifDisplay(cell.attendanceType, cell.oifNumber));
            return <td key={key} className={[future ? 'is-future' : '', off ? 'is-off' : '', cell?.isOnLeave ? 'is-leave' : ''].join(' ')}>
              <div className="attendance-calendar__day-heading"><time dateTime={key}>{Number(key.slice(-2))}</time>
                {!future && cell && <span className="attendance-calendar__oif" title={`OIF: ${oif || '—'}`}>{oif || '—'}</span>}
              </div>
              {date?.holidayName && <div className="attendance-calendar__holiday" title={date.holidayName}>{date.holidayName}</div>}
              {future ? <p className="attendance-calendar__note">Upcoming</p> : !cell ? <p className="attendance-calendar__note">No record</p> : <>
                <dl>
                  <div className="attendance-calendar__training"><dt className="visually-hidden">Training hours</dt><dd>{Number(cell.classHandlingHours || 0).toFixed(1)}h</dd></div>
                  <div className="attendance-calendar__mock"><dt className="visually-hidden">Mock / prep hours</dt><dd>{Number(cell.mockPrepHours || 0).toFixed(1)}h</dd></div>
                  <div title={foodLabels[cell.foodAllowance] || 'None'}><dt className="visually-hidden">Food allowance</dt><dd aria-label={foodLabels[cell.foodAllowance] || 'None'}>{foodShortLabels[cell.foodAllowance] || 'None'}</dd></div>
                </dl>
              </>}
            </td>;
          })}
        </tr>)}</tbody>
      </table>
    </div>
    <footer className="attendance-calendar__totals">
      <span>OIF <strong>{Number(row.totals?.oifDays || 0)} days</strong></span>
      <span>Training <strong>{Number(row.totals?.classHandlingHours || 0).toFixed(1)} h</strong></span>
      <span>Mock / prep <strong>{Number(row.totals?.mockPrepHours || 0).toFixed(1)} h</strong></span>
      <span>Food allowance <strong>{marked} marked days</strong></span>
      <div className="attendance-calendar__legend">
        <span>Cell format: date + OIF → <span className="attendance-calendar__training">Training hours</span> + <span className="attendance-calendar__mock">Mock / prep hours</span> → food allowance.</span>
        <span>B: Breakfast · L: Lunch · D: Dinner · None: No allowance</span>
      </div>
    </footer>
  </article>;
}
