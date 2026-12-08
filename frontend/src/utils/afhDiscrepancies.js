import { monthCalendarDates } from './trainerCalendarDates.js';
import { formatTrainerAttendanceOifDisplay } from './trainerAttendanceTypes.js';

// TOMS working follows the original report; qualifying punch durations also
// reconcile WFH/OD (8 hours) and Permission (6 hours) without changing HRMS status.
const workingTypes = new Set(['oif', 'week_off_oif', 'holiday_oif']);
const minimumMinutes = { wfh: 480, od: 480, permission: 360 };
const punchSeconds = value => {
  const match = String(value || '').trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?$/i);
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = Number(match[2]), second = Number(match[3] || 0), period = match[4]?.toLowerCase();
  if (minute > 59 || second > 59 || (period ? hour < 1 || hour > 12 : hour > 23)) return null;
  if (period) hour = hour % 12 + (period === 'pm' ? 12 : 0);
  return hour * 3600 + minute * 60 + second;
};

export function afhPunchDurationMinutes(record) {
  const start = punchSeconds(record?.punch_in), end = punchSeconds(record?.punch_out);
  // Do not invent a next-day punch-out from reversed or incomplete times.
  return start === null || end === null || end < start ? null : (end - start) / 60;
}

export function buildAfhDiscrepancies(snapshot, month, today) {
  const toms = new Map((snapshot?.tomsGrid?.rows || []).map(row => [String(row.trainer.employeeId), row]));
  const afh = new Map((snapshot?.records || []).map(row => [`${row.associate_id}|${row.date}`, row]));
  const loaded = new Set(snapshot?.loadedDates || []);
  const comparisons = [], daily = [];
  for (const date of monthCalendarDates(month).filter(date => date <= today)) {
    const summary = { date, trainers: 0, tomsWorking: 0, afhPresent: 0, both: 0, durationMatches: 0, tomsOnly: 0, afhOnly: 0, missingAfh: 0, unchecked: 0 };
    for (const trainer of snapshot?.trainers || []) {
      const employeeId = String(trainer.employeeId);
      const cell = toms.get(employeeId)?.days?.[date];
      const record = afh.get(`${employeeId}|${date}`);
      const working = Boolean(cell && workingTypes.has(cell.attendanceType) && String(cell.oifNumber || '').trim());
      const present = record?.status === 'Present';
      const durationMinutes = afhPunchDurationMinutes(record);
      const requiredMinutes = minimumMinutes[String(record?.status || '').trim().toLowerCase()];
      const durationMatch = working && requiredMinutes !== undefined && durationMinutes !== null && durationMinutes >= requiredMinutes;
      const durationDisplay = durationMinutes === null ? 'Unavailable' : `${Math.floor(durationMinutes / 60)}h ${Math.floor(durationMinutes % 60)}m`;
      let kind, finding;
      if (!cell || !loaded.has(date)) {
        kind = 'unchecked';
        finding = !cell ? 'TOMS data unavailable' : 'AFH not synced';
      } else if (!record) {
        kind = 'missingAfh'; finding = 'Missing AFH record';
      } else if (working && !present && !durationMatch) {
        kind = 'tomsOnly'; finding = requiredMinutes === undefined ? 'TOMS working, AFH not qualifying'
          : `TOMS working; ${record.status} requires at least ${requiredMinutes / 60}h of valid punches`;
      } else if (!working && present) {
        kind = 'afhOnly'; finding = 'AFH Present, TOMS not working';
      } else {
        kind = 'match'; finding = durationMatch ? `Match: TOMS working; ${record.status} punch duration meets ${requiredMinutes / 60}h minimum`
          : working ? 'Match: working and Present' : 'Neither marked working / Present';
      }
      summary.trainers++;
      if (kind !== 'unchecked') {
        if (working) summary.tomsWorking++;
        if (present) summary.afhPresent++;
        if (working && present) summary.both++;
        if (durationMatch) summary.durationMatches++;
      }
      if (kind !== 'match') summary[kind]++;
      comparisons.push({ date, employeeId, name: trainer.name, kind, finding,
        tomsDisplay: cell ? cell.oifDisplay || formatTrainerAttendanceOifDisplay(cell.attendanceType, cell.oifNumber) || 'Blank OIF' : 'Unavailable',
        tomsType: cell?.attendanceType || '', afhStatus: record?.status || (loaded.has(date) ? 'No record' : 'Not synced'),
        punchIn: record?.punch_in || '—', punchOut: record?.punch_out || '—', durationDisplay, comments: record?.comments || '',
        syncedAt: snapshot?.daySyncedAt?.[date] || null });
    }
    daily.push(summary);
  }
  return { daily, comparisons };
}
