const snapshots = new Map();
export const getAfhSnapshot = key => snapshots.get(key) || null;
export function rememberAfhSnapshot(key, snapshot) {
  snapshots.delete(key);
  snapshots.set(key, snapshot);
  if (snapshots.size > 8) snapshots.delete(snapshots.keys().next().value);
  return snapshot;
}
export function getAfhToday(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type).value).join('-');
}
export function getAfhMonthOptions(today = getAfhToday()) {
  const months = [];
  for (let index = 2026 * 12 + 10, end = Number(today.slice(0, 4)) * 12 + Number(today.slice(5, 7)) - 1; index <= end; index++) {
    months.push(`${Math.floor(index / 12)}-${String(index % 12 + 1).padStart(2, '0')}`);
  }
  return months.reverse();
}
export function mergeAfhDay(snapshot, day) {
  // An older source-cache response must not roll back a newer saved day.
  if (Date.parse(snapshot?.daySyncedAt?.[day.start]) > Date.parse(day.syncedAt)) return snapshot;
  const trainers = day.trainers || snapshot?.trainers || [];
  const ids = new Set(trainers.map(trainer => trainer.employeeId));
  const timestamps = { ...(snapshot?.daySyncedAt || {}) };
  timestamps[day.start] = day.syncedAt;
  const sortedTimestamps = Object.values(timestamps).sort();
  const loadedDates = [...new Set([...(snapshot?.loadedDates || []), day.start])].sort();
  return { ...snapshot, trainers, rosterCount: trainers.length, loadedDates, loadedDays: loadedDates.length,
    records: [...(snapshot?.records || []).filter(record => record.date !== day.start), ...day.records]
      .filter(record => ids.has(record.associate_id)),
    daySyncedAt: timestamps, latestSyncedAt: sortedTimestamps.at(-1) || null,
    syncedAt: sortedTimestamps[0] || snapshot?.syncedAt || null };
}
