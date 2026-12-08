import { monthCalendarDates } from './trainerCalendarDates.js';
import { formatTrainerAttendanceOifDisplay } from './trainerAttendanceTypes.js';

// Keep the original verification report's definition: only these OIF-backed
// types with a nonempty number count as TOMS working; AFH must be Present.
const workingTypes = new Set(['oif', 'week_off_oif', 'holiday_oif']);
export function buildAfhDiscrepancies(snapshot, month, today) {
  const toms = new Map((snapshot?.tomsGrid?.rows || []).map(row => [String(row.trainer.employeeId), row]));
  const afh = new Map((snapshot?.records || []).map(row => [`${row.associate_id}|${row.date}`, row]));
  const loaded = new Set(snapshot?.loadedDates || []);
  const comparisons = [], daily = [];
  for (const date of monthCalendarDates(month).filter(date => date <= today)) {
    const summary = { date, trainers: 0, tomsWorking: 0, afhPresent: 0, both: 0, tomsOnly: 0, afhOnly: 0, missingAfh: 0, unchecked: 0 };
    for (const trainer of snapshot?.trainers || []) {
      const employeeId = String(trainer.employeeId);
      const cell = toms.get(employeeId)?.days?.[date];
      const record = afh.get(`${employeeId}|${date}`);
      const working = Boolean(cell && workingTypes.has(cell.attendanceType) && String(cell.oifNumber || '').trim());
      const present = record?.status === 'Present';
      let kind, finding;
      if (!cell || !loaded.has(date)) {
        kind = 'unchecked';
        finding = !cell ? 'TOMS data unavailable' : 'AFH not synced';
      } else if (!record) {
        kind = 'missingAfh'; finding = 'Missing AFH record';
      } else if (working && !present) {
        kind = 'tomsOnly'; finding = 'TOMS working, AFH not Present';
      } else if (!working && present) {
        kind = 'afhOnly'; finding = 'AFH Present, TOMS not working';
      } else {
        kind = 'match'; finding = working ? 'Match: working and Present' : 'Neither marked working / Present';
      }
      summary.trainers++;
      if (kind !== 'unchecked') {
        if (working) summary.tomsWorking++;
        if (present) summary.afhPresent++;
        if (working && present) summary.both++;
      }
      if (kind !== 'match') summary[kind]++;
      comparisons.push({ date, employeeId, name: trainer.name, kind, finding,
        tomsDisplay: cell ? cell.oifDisplay || formatTrainerAttendanceOifDisplay(cell.attendanceType, cell.oifNumber) || 'Blank OIF' : 'Unavailable',
        tomsType: cell?.attendanceType || '', afhStatus: record?.status || (loaded.has(date) ? 'No record' : 'Not synced'),
        punchIn: record?.punch_in || '—', punchOut: record?.punch_out || '—', comments: record?.comments || '',
        syncedAt: snapshot?.daySyncedAt?.[date] || null });
    }
    daily.push(summary);
  }
  return { daily, comparisons };
}
