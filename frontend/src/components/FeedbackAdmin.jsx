import { useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../services/api.js';

export default function FeedbackAdmin() {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function request(open) {
    setBusy(true);
    setError('');
    try {
      const path = '/auth/manager-feedback';
      if (typeof open === 'boolean') await api.put(path, { open });
      setData((await api.get(path)).data);
    } catch {
      setError('Could not verify the feedback status. Refresh before trying again.');
      setData(null);
    } finally {
      setBusy(false);
    }
  }
  return <details className="p-3 border rounded-3" onToggle={e => {
    if (e.currentTarget.open) request();
  }}>
    <summary className="fw-semibold">Manager feedback</summary>
    <p className="mt-3">Sharing requires every trainer account to answer two questions before using TOMS. Each answer needs 10 words. Closing the form restores access and keeps responses.</p>
    {error && <p role="alert">{error}</p>}
    <div className="d-flex gap-2 align-items-center flex-wrap">
      {data && <button className="btn btn-primary" disabled={busy} onClick={() => request(!data.open)}>
        {data.open ? 'Close form' : 'Share with trainers'}
      </button>}
      <button className="btn btn-outline-secondary" disabled={busy} onClick={() => request()}>{busy ? 'Loading…' : 'Refresh'}</button>
      <Link className="btn btn-outline-secondary" to="/manager-feedback">Open form</Link>
      {data && <span role="status">{data.open ? 'Open' : 'Closed'} · {data.responses.length} responses</span>}
    </div>
    {data?.responses.map(({ name, growth, improve, guest }, index) => <article className="mt-3 border-top pt-3 text-break" key={index}>
      <strong>{name}</strong>{guest && <span className="badge text-bg-secondary ms-2">Guest</span>}
      <p style={{ whiteSpace: 'pre-wrap' }}><b>Growth</b> — {growth}</p>
      <p style={{ whiteSpace: 'pre-wrap' }}><b>What to improve</b> — {improve}</p>
    </article>)}
  </details>;
}
