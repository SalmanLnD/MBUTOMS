export function afhCellText(record) {
  if (!record) return 'No record';
  // Retain leave, weekly-off and pending statuses rather than inventing an absence.
  const status = record.status || 'Unknown';
  return `${status} (${record.punch_in || '—'} – ${record.punch_out || '—'})`;
}

export function buildAfhMatrix(records, trainers = []) {
  const rows = new Map(trainers.map(trainer => [trainer.employeeId, {
    employeeId: trainer.employeeId, name: trainer.name, days: new Map(),
  }]));
  for (const record of records) {
    if (!rows.has(record.associate_id)) rows.set(record.associate_id, {
      employeeId: record.associate_id, name: record.name, days: new Map(),
    });
    rows.get(record.associate_id).days.set(record.date, record);
  }
  return [...rows.values()].sort((a, b) => a.name.localeCompare(b.name));
}
