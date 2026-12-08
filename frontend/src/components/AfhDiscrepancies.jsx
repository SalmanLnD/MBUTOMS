import { useMemo, useState } from 'react';
import { buildAfhDiscrepancies } from '../utils/afhDiscrepancies.js';

const formatTime = value => value ? `${new Date(value).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST` : 'Not synced';
export default function AfhDiscrepancies({ snapshot, month, today, search, status, loading }) {
  const [filter, setFilter] = useState('exceptions');
  const { daily, comparisons } = useMemo(() => buildAfhDiscrepancies(snapshot, month, today), [snapshot, month, today]);
  const exceptions = comparisons.filter(row => !['match', 'unchecked'].includes(row.kind));
  const unchecked = comparisons.filter(row => row.kind === 'unchecked').length;
  const query = search.trim().toLowerCase();
  const visible = comparisons.filter(row => (filter === 'all' || filter === 'exceptions' && !['match', 'unchecked'].includes(row.kind) || row.kind === filter)
    && (!status || row.afhStatus === status)
    && `${row.name} ${row.employeeId} ${row.comments}`.toLowerCase().includes(query));
  return <div>
    <p className="small text-muted">TOMS working = nonblank OIF / IT on OIF, week-off OIF or holiday OIF days. AFH Present = exact HRMS “Present”. WFH / OD with at least 8h of punches, or Permission with at least 6h, also match when TOMS shows working. Duration uses valid same-day punch-in/out; source statuses stay unchanged. This comparison does not change attendance.</p>
    <div className="d-flex flex-wrap gap-3 mb-3" role="status">
      <span><strong>{exceptions.length}</strong> discrepancies</span>
      <span><strong>{unchecked}</strong> awaiting data</span>
      <span className="small text-muted">TOMS last checked: {formatTime(snapshot?.tomsCheckedAt)}</span>
    </div>
    <div className="table-responsive afh-discrepancy-summary mb-3" tabIndex={0} role="region" aria-label="Daily attendance comparison totals">
      <table className="table table-bordered table-sm align-middle">
        <caption>Daily totals for all active MBU trainers; search and status filters apply to the details below.</caption>
        <thead><tr>{['Date', 'Trainers', 'TOMS working', 'AFH Present', 'Both Present', 'Duration matches', 'TOMS only', 'AFH only', 'Missing AFH', 'Awaiting data'].map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
        <tbody>{daily.map(day => <tr key={day.date}><th scope="row">{day.date}</th>{['trainers', 'tomsWorking', 'afhPresent', 'both', 'durationMatches', 'tomsOnly', 'afhOnly', 'missingAfh', 'unchecked'].map(key => <td key={key}>{day[key]}</td>)}</tr>)}</tbody>
      </table>
    </div>
    <div className="mb-3"><label htmlFor="afh-discrepancy-filter" className="form-label">Comparison details</label>
      <select id="afh-discrepancy-filter" className="form-select w-auto mw-100" value={filter} onChange={event => setFilter(event.target.value)}>
        <option value="exceptions">Discrepancies only</option><option value="tomsOnly">TOMS working, AFH not qualifying</option>
        <option value="afhOnly">AFH Present, TOMS not working</option><option value="missingAfh">Missing AFH records</option>
        <option value="unchecked">Awaiting data</option><option value="all">All comparisons</option>
      </select>
    </div>
    <div className="table-responsive afh-discrepancies" tabIndex={0} role="region" aria-label="Trainer attendance discrepancy details" aria-busy={loading}>
      <table className="table table-bordered table-sm align-middle">
        <caption>{visible.length} comparisons shown. AFH timestamps are per date; saved results stay visible while syncing.</caption>
        <thead><tr>{['Date', 'Trainer', 'TOMS / type', 'AFH status', 'Punch in', 'Punch out', 'Punch duration', 'Finding', 'AFH last synced'].map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
        <tbody>{visible.map(row => <tr key={`${row.employeeId}|${row.date}`}>
          <td>{row.date}</td><th scope="row">{row.name}<small className="d-block text-muted">{row.employeeId}</small></th>
          <td>{row.tomsDisplay}<small className="d-block text-muted">{row.tomsType}</small></td><td>{row.afhStatus}</td>
          <td>{row.punchIn}</td><td>{row.punchOut}</td><td>{row.durationDisplay}</td><td>{row.finding}{row.comments && <small className="d-block text-muted">{row.comments}</small>}</td><td>{formatTime(row.syncedAt)}</td>
        </tr>)}</tbody>
      </table>
      {!visible.length && <p className="text-center text-muted py-3">{!snapshot?.tomsGrid ? 'Waiting for TOMS attendance before comparing.' : unchecked ? 'No matching discrepancies in checked data. Some comparisons are still awaiting data.' : 'No comparisons match the selected filters.'}</p>}
    </div>
  </div>;
}
