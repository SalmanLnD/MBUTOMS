import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import api from '../services/api.js';
import './managerFeedback.css';

const questions = [
  ['growth', 'What did you improve while working with me? How did I help or hinder your growth?'],
  ['improve', 'What should I do better as your manager?'],
];
const countWords = text => text.split(/\s+/u).filter(word => /\p{L}/u.test(word)).length;

export default function ManagerFeedback({ preview = false, guest = false }) {
  const { logout, reloadSession } = useAuth();
  const [name, setName] = useState('');
  const [answers, setAnswers] = useState({ growth: '', improve: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [guestOpen, setGuestOpen] = useState(true);
  const [statusLoading, setStatusLoading] = useState(guest);
  const nameReady = !guest || name.trim().length >= 2;
  const ready = nameReady && questions.every(([id]) => countWords(answers[id]) >= 10);

  useEffect(() => {
    if (!guest) return;
    let active = true;
    api.get('/auth/manager-feedback/status')
      .then(({ data }) => { if (active) setGuestOpen(Boolean(data?.open)); })
      .catch(() => { if (active) setError('Could not check form status. Please refresh and try again.'); })
      .finally(() => { if (active) setStatusLoading(false); });
    return () => { active = false; };
  }, [guest]);

  async function submit(event) {
    event.preventDefault();
    if (busy || !ready || (guest && !guestOpen)) return;
    setError('');
    setNotice('');
    if (preview) {
      setNotice('Preview mode — your answers were not saved.');
      return;
    }
    setBusy(true);
    try {
      if (guest) {
        await api.post('/auth/manager-feedback/guest', { name: name.trim(), ...answers });
        setSubmitted(true);
        return;
      }
      await api.post('/auth/manager-feedback', answers);
      await reloadSession();
    } catch (err) {
      setError(err.response?.data?.message || 'Could not save your feedback. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return <main className="theri-page">
    <form className="theri-card" onSubmit={submit}>
      <div className="theri-scene">
        <img src="/manager-theri.png" alt="Feedback banner" />
      </div>
      <div className="theri-body">
        <div className="theri-row">
          {guest
            ? <Link to="/timetable">← Back to TOMS</Link>
            : preview
              ? <Link to="/dashboard">← Back to dashboard</Link>
              : <button type="button" disabled={busy} onClick={logout}>Sign out</button>}
        </div>
        <h1 lang="ta-Latn">Na unakku epdi patta manager?</h1>
        {submitted ? <>
          <p role="status">Thank you, {name.trim()}! Your feedback has been submitted.</p>
          <Link className="theri-submit theri-done-link" to="/timetable">Continue to TOMS →</Link>
        </> : <>
          <p>
            {guest
              ? 'Tell me in your own words. Enter your name and write at least 10 words per answer.'
              : 'Tell me in your own words. Write at least 10 words per answer to continue to TOMS.'}
          </p>
          {guest && !statusLoading && !guestOpen && (
            <p role="alert">Feedback form is currently closed.</p>
          )}
          {guest && (
            <div className="theri-question">
              <label htmlFor="guest-name">Your name</label>
              <input id="guest-name" type="text" required minLength={2} maxLength={120}
                value={name} disabled={busy || !guestOpen} autoComplete="name"
                placeholder="Enter your name"
                onChange={e => setName(e.target.value)} />
            </div>
          )}
          {questions.map(([id, label], index) => {
            const count = countWords(answers[id]);
            return <div className="theri-question" key={id}>
              <label htmlFor={id}><b>0{index + 1}</b> {label}</label>
              <textarea id={id} required maxLength={5000} rows={3} value={answers[id]}
                disabled={busy || (guest && !guestOpen)} aria-describedby={id + '-count'}
                onChange={e => setAnswers({ ...answers, [id]: e.target.value })} />
              <small id={id + '-count'}>{count} words · {count < 10 ? (10 - count) + ' more needed' : 'Minimum met ✓'}</small>
            </div>;
          })}
          {error && <p role="alert">{error}</p>}
          {notice && <p role="status">{notice}</p>}
          <button className="theri-submit" disabled={!ready || busy || (guest && (!guestOpen || statusLoading))}>
            {busy ? 'Saving…' : guest ? 'Submit feedback →' : 'Submit & continue to TOMS →'}
          </button>
        </>}
      </div>
    </form>
  </main>;
}
