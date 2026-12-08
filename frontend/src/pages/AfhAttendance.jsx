import { useEffect, useMemo, useState } from 'react';
import api, { isAbortError } from '../services/api.js';
import { afhCellText, buildAfhMatrix } from '../utils/attendanceViews.js';
import { getAfhMonthOptions, getAfhSnapshot, getAfhToday, mergeAfhDay, rememberAfhSnapshot } from '../utils/afhSnapshotCache.js';
import { monthCalendarDates } from '../utils/trainerCalendarDates.js';
import { useAuth } from '../context/AuthContext.jsx';
import AfhDiscrepancies from '../components/AfhDiscrepancies.jsx';
import '../styles/afh-attendance.css';

export default function AfhAttendance() {
  const { user } = useAuth();
  const today = getAfhToday();
  const [month, setMonth] = useState(() => getAfhToday().slice(0, 7));
  const session = JSON.stringify([user?._id, user?.sessionVersion, user?.role, user?.impersonating, user?.impersonator?._id]);
  const cacheKey = `${session}:${month}`;
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [view, setView] = useState('attendance');
  const [comparisonError, setComparisonError] = useState('');
  const [loadedSnapshot, setLoadedSnapshot] = useState(() => ({ key: cacheKey, data: getAfhSnapshot(cacheKey) }));
  const snapshot = loadedSnapshot.key === cacheKey ? loadedSnapshot.data : getAfhSnapshot(cacheKey);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => { setStatus(''); }, [month]);

  useEffect(() => {
    const controller = new AbortController();
    let timer;
    let current = getAfhSnapshot(cacheKey);
    const publish = data => {
      if (controller.signal.aborted) return;
      current = rememberAfhSnapshot(cacheKey, data);
      setLoadedSnapshot({ key: cacheKey, data: current });
    };
    if (current) publish(current);
    async function sync() {
      setLoading(true);
      setProgress(0);
      setError('');
      setComparisonError('');
      try {
        let snapshotError = false;
        try {
          const { data } = await api.get('/afh-attendance/snapshot', { params: { month }, signal: controller.signal });
          publish({ ...data, tomsGrid: current?.tomsGrid, tomsCheckedAt: current?.tomsCheckedAt });
        } catch (err) {
          if (controller.signal.aborted || isAbortError(err)) throw err;
          if ([401, 403].includes(err.response?.status)) throw err;
          snapshotError = true;
        }
        try {
          const { data } = await api.get('/attendance/trainer-grid', {
            params: { month, refresh: '1' }, signal: controller.signal,
          });
          if (data.month !== month || !Array.isArray(data.rows)) throw new Error('Unexpected TOMS attendance response');
          publish({ ...current, tomsGrid: data, tomsCheckedAt: new Date().toISOString() });
        } catch (err) {
          if (controller.signal.aborted || isAbortError(err)) throw err;
          if ([401, 403].includes(err.response?.status)) throw err;
          setComparisonError('TOMS comparison could not refresh. Last checked TOMS data remains visible when available; discrepancies may be outdated.');
        }
        // Prioritize recent real dates; never wait through future December dates.
        const ranges = monthCalendarDates(month).filter(date => date <= getAfhToday()).reverse()
          .map(date => ({ start: date, end: date }));
        const failures = [];
        let completed = 0;
        // Limit concurrent export requests so the HRMS remains responsive.
        async function worker() {
          while (ranges.length && !controller.signal.aborted) {
            const params = ranges.shift();
            try {
              const { data } = await api.get('/afh-attendance', { params, signal: controller.signal, timeout: 65000, skipRetry: true });
              if (!controller.signal.aborted) {
                publish(mergeAfhDay(current, data));
              }
            } catch (err) {
              if (controller.signal.aborted || isAbortError(err)) throw err;
              failures.push(params.start);
            }
            if (!controller.signal.aborted) setProgress(++completed);
          }
        }
        const workers = await Promise.allSettled([worker(), worker()]);
        const failed = workers.find(result => result.status === 'rejected');
        if (failed) throw failed.reason;
        if (!controller.signal.aborted && failures.length) setError(`HRMS sync failed for ${failures.length} dates: ${failures.map(date => date.slice(-2)).join(', ')}. Saved data remains visible; these dates will retry on the next sync.`);
        else if (!controller.signal.aborted && snapshotError) setError('Saved attendance could not be loaded. Showing successful background sync results.');
      } catch (err) {
        if (!controller.signal.aborted && !isAbortError(err)) setError(err.response?.data?.message || 'Could not sync HRMS attendance. Try refreshing.');
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          timer = window.setTimeout(sync, 60000);
        }
      }
    }
    sync();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [month, refresh, cacheKey]);

  const records = snapshot?.records || [];
  const statuses = [...new Set(records.map(row => row.status))].sort();
  const visible = useMemo(() => records.filter(row => (!status || row.status === status)
    && `${row.name} ${row.associate_id} ${row.comments}`.toLowerCase().includes(search.trim().toLowerCase())), [records, search, status]);
  const dates = useMemo(() => monthCalendarDates(month), [month]);
  const matrix = useMemo(() => buildAfhMatrix(records, snapshot?.trainers).filter(row => {
    const query = search.trim().toLowerCase();
    return (!query || `${row.name} ${row.employeeId}`.toLowerCase().includes(query)
      || [...row.days.values()].some(day => day.comments?.toLowerCase().includes(query)))
      && (!status || [...row.days.values()].some(day => day.status === status));
  }), [records, snapshot?.trainers, search, status]);
  const loadedDates = new Set(snapshot?.loadedDates || []);

  return <section className="container-fluid py-3" aria-labelledby="afh-title">
    <div className="d-flex flex-wrap justify-content-between align-items-start gap-3 mb-3">
      <div><h1 id="afh-title" className="h3">AFH Attendance</h1>
        <p className="text-muted mb-0">Attendance from HRMS · Active MBU trainers only</p></div>
      <button className="btn btn-outline-primary" disabled={loading} onClick={() => setRefresh(value => value + 1)}>
        {loading ? 'Syncing…' : 'Refresh from HRMS'}
      </button>
    </div>
    <div className="btn-group mb-3" role="group" aria-label="AFH attendance view">
      <button type="button" className={`btn ${view === 'attendance' ? 'btn-primary' : 'btn-outline-primary'}`} aria-pressed={view === 'attendance'} onClick={() => setView('attendance')}>Attendance</button>
      <button type="button" className={`btn ${view === 'discrepancies' ? 'btn-primary' : 'btn-outline-primary'}`} aria-pressed={view === 'discrepancies'} onClick={() => setView('discrepancies')}>Discrepancies</button>
    </div>
    <div className="card mb-3"><div className="card-body d-flex flex-wrap align-items-end gap-3">
      <div><label className="form-label" htmlFor="afh-month">Month</label>
        <select id="afh-month" className="form-select" value={month} onChange={event => setMonth(event.target.value)}>
          {getAfhMonthOptions(today).map(value => <option key={value} value={value}>{new Date(`${value}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })}</option>)}
        </select></div>
      <div><label className="form-label" htmlFor="afh-search">Search trainers</label>
        <input id="afh-search" className="form-control" placeholder="Name, associate ID or comments" value={search} onChange={event => setSearch(event.target.value)} /></div>
      <div><label className="form-label" htmlFor="afh-status">HRMS status</label>
        <select id="afh-status" className="form-select" value={status} onChange={event => setStatus(event.target.value)}>
          <option value="">All statuses</option>{statuses.map(value => <option key={value}>{value}</option>)}
        </select></div>
    </div></div>
    {error && <div className="alert alert-danger" role="alert">{error}{snapshot && ' Showing available records; some dates may be missing or outdated.'}</div>}
    {view === 'discrepancies' && comparisonError && <div className="alert alert-warning" role="alert">{comparisonError}</div>}
    <p className="small text-muted" role="status" aria-live="polite">
      {loading ? `Updating in background… ${progress}/${dates.filter(date => date <= today).length} dates checked. ` : ''}
      {snapshot ? `${snapshot.trainers?.length || 0} active MBU trainers · ${matrix.length} shown · ${visible.length} of ${records.length} records · ${snapshot.loadedDays || 0} saved dates${snapshot.latestSyncedAt ? ` · Last update: ${new Date(snapshot.latestSyncedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST` : ' · No saved HRMS data yet'}`
        : 'Loading the active trainer roster and saved attendance…'}
    </p>
    {view === 'discrepancies' ? <AfhDiscrepancies snapshot={snapshot} month={month} today={today} search={search} status={status} loading={loading} /> : <div className="table-responsive afh-matrix" tabIndex={0} role="region" aria-label="HRMS attendance by trainer and date" aria-busy={loading}>
      <table className="table table-bordered align-middle">
        <caption>HRMS attendance matched by associate ID to active MBU trainers.</caption>
        <thead><tr><th scope="col" className="afh-trainer">Trainer</th>{dates.map(date => <th scope="col" key={date}>{new Date(`${date}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', weekday: 'short', timeZone: 'UTC' })}</th>)}</tr></thead>
        <tbody>{matrix.map(row => <tr key={row.employeeId}>
          <th scope="row" className="afh-trainer">{row.name}<small className="d-block text-muted">{row.employeeId}</small></th>
          {dates.map(date => {
            const record = row.days.get(date);
            const filtered = record && status && record.status !== status;
            const tone = !filtered && record?.status?.toLowerCase();
            return <td key={date} className={tone === 'present' ? 'is-present' : tone === 'absent' ? 'is-absent' : ''}
              title={record ? `HRMS: ${record.status}. Duration: ${record.duration || '—'}. ${record.comments || ''}` : undefined}>
              {filtered ? 'Filtered out' : record ? afhCellText(record) : date > today ? 'Upcoming' : loadedDates.has(date) ? 'No record' : 'Not synced'}
            </td>;
          })}
        </tr>)}</tbody>
      </table>
      {snapshot && !matrix.length && <p className="text-center text-muted py-4">No trainers match your filters.</p>}
    </div>}
  </section>;
}
