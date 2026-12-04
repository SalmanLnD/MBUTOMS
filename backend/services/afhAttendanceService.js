export const AFH_FIELDS = ['associate_id', 'name', 'date', 'punch_in', 'punch_out', 'duration', 'status', 'comments'];

export const activeAfhTrainerFilter = {
  status: 'active', employmentStatus: { $nin: ['resigned', 'relocated'] },
  createdAsBulkReplacement: { $ne: true },
};

export const currentAfhMonth = (now = new Date()) => {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit' }).formatToParts(now);
  return `${parts.find(part => part.type === 'year').value}-${parts.find(part => part.type === 'month').value}`;
};

export function validateAfhMonth(month) {
  if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)
    || month < '2026-11' || month > currentAfhMonth()) {
    throw Object.assign(new Error('Choose a month from November 2026 through the current month.'), { statusCode: 400 });
  }
}

export function buildAfhSnapshot(month, trainers, days) {
  const ids = new Set(trainers.map(trainer => String(trainer.employeeId).trim()));
  const records = days.flatMap(day => day.records).filter(record => ids.has(record.associate_id));
  const timestamps = days.map(day => new Date(day.syncedAt).toISOString()).sort();
  return { month, trainers: trainers.map(trainer => ({ employeeId: trainer.employeeId, name: trainer.name })),
    records, rosterCount: trainers.length, count: records.length,
    loadedDates: days.map(day => day.date).sort(), loadedDays: days.length,
    daySyncedAt: Object.fromEntries(days.map(day => [day.date, new Date(day.syncedAt).toISOString()])),
    syncedAt: timestamps[0] || null, latestSyncedAt: timestamps.at(-1) || null };
}

export function validateAfhRange(start, end) {
  const valid = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(`${value}T00:00:00Z`))
    && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
  if (!valid(start) || !valid(end) || start.slice(0, 7) !== end.slice(0, 7)
    || end < start || (Date.parse(end) - Date.parse(start)) / 86400000 > 4) {
    const error = new Error('Choose a valid range of up to five days in one month.');
    error.statusCode = 400;
    throw error;
  }
  validateAfhMonth(start.slice(0, 7));
}

export function filterAfhRecords(payload, start, end, trainers) {
  if (payload?.ok !== true || payload.start !== start || payload.end !== end
    || !Array.isArray(payload.records) || payload.count !== payload.records.length
    || payload.records.some(row => !row || typeof row.associate_id !== 'string'
      || typeof row.date !== 'string' || row.date < start || row.date > end)) {
    throw new Error('HRMS returned an unexpected attendance response.');
  }
  const ids = new Set(trainers.map(trainer => String(trainer.employeeId).trim()));
  return payload.records.filter(row => ids.has(row.associate_id.trim())).map(row =>
    Object.fromEntries(AFH_FIELDS.map(field => [field, typeof row[field] === 'string'
      ? field === 'associate_id' ? row[field].trim() : row[field] : ''])));
}

// A slower request (or cached response on another instance) must not replace a
// newer snapshot. Unique-date upsert collisions mean another writer won the race.
export const saveAfhSnapshot = async (model, day) => {
  const filter = { date: day.date, $or: [{ syncedAt: { $lte: day.syncedAt } }, { syncedAt: { $exists: false } }] };
  try { await model.updateOne(filter, { $set: day }, { upsert: true }); }
  catch (error) {
    if (error.code !== 11000) throw error;
    await model.updateOne(filter, { $set: day });
  }
};

// Cache source responses briefly; roster filtering is always applied by the route.
export function createAfhSource({ env = process.env, request = fetch, now = Date.now } = {}) {
  const cache = new Map();
  return async (start, end) => {
    validateAfhRange(start, end);
    if (!env.ATTENDANCE_HRMS_EXPORT_URL || !env.ATTENDANCE_SHARE_API_KEY) {
      const error = new Error('HRMS attendance connection is not configured on the server.');
      error.statusCode = 503;
      throw error;
    }
    const key = `${start}:${end}`;
    const entry = cache.get(key);
    if (entry && now() - entry.createdAt < 60000) return entry.promise;
    const promise = (async () => {
      const url = new URL(env.ATTENDANCE_HRMS_EXPORT_URL);
      if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Invalid HRMS connection configuration.');
      url.searchParams.set('start', start);
      url.searchParams.set('end', end);
      const response = await request(url, {
        headers: { 'X-API-Key': env.ATTENDANCE_SHARE_API_KEY, Accept: 'application/json' },
        redirect: 'error', signal: AbortSignal.timeout(55000),
      });
      if (!response.ok) throw new Error(`HRMS attendance request failed (HTTP ${response.status}).`);
      const payload = await response.json();
      return { payload, syncedAt: new Date(now()).toISOString() };
    })();
    cache.set(key, { createdAt: now(), promise });
    // Bound the cache even when dates are requested in many combinations.
    if (cache.size > 128) cache.delete(cache.keys().next().value);
    try { return await promise; } catch (error) { cache.delete(key); throw error; }
  };
}
