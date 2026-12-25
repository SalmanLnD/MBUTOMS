import { useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import api from '../services/api.js';
import './managerFeedback.css';

const questions = [
  ['growth', 'What did you improve while working with me? How did I help or hinder your growth?'],
  ['improve', 'What should I do better as your manager?'],
];
const countWords = text => text.split(/\s+/u).filter(word => /\p{L}/u.test(word)).length;

export default function ManagerFeedback({ preview = false }) {
  const { user, logout, reloadSession } = useAuth();
  const [answers, setAnswers] = useState({ growth: '', improve: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reveal, setReveal] = useState(false);
  const ready = questions.every(([id]) => countWords(answers[id]) >= 10);

  if (preview && (user?.isDemo || user?.impersonating)) {
    return <Navigate to="/dashboard" replace />;
  }

  async function submit(event) {
    event.preventDefault();
    if (busy || !ready) return;
    setError('');
    setNotice('');
    if (preview) {
      setNotice('Preview mode — your answers were not saved.');
      return;
    }
    setBusy(true);
    try {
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
        <img src="/manager-theri.png" alt="Samantha points to herself as Vijay smiles, thinking about his answer." />
        <span>Me · Samantha</span><span>You · Vijay</span>
      </div>
      <div className="theri-body">
        <div className="theri-row">
          <button type="button" className="theri-ticket" aria-expanded={reveal}
            onClick={() => setReveal(!reveal)}>★ Theri · Take 01</button>
          {preview
            ? <Link to="/dashboard">← Back to dashboard</Link>
            : <button type="button" disabled={busy} onClick={logout}>Sign out</button>}
        </div>
        {reveal && <p className="theri-secret" lang="ta-Latn">Vijay: “Manager-ku feedback-ah? Inga naan dhaan examiner!” 😎</p>}
        <h1 lang="ta-Latn">Na unakku epdi patta manager?</h1>
        <p>Tell me in your own words. Write at least 10 words per answer to continue to TOMS. Admins can see your name with your answers.</p>
        {questions.map(([id, label], index) => {
          const count = countWords(answers[id]);
          return <div className="theri-question" key={id}>
            <label htmlFor={id}><b>0{index + 1}</b> {label}</label>
            <textarea id={id} required maxLength={5000} rows={3} value={answers[id]}
              disabled={busy} aria-describedby={id + '-count'}
              onChange={e => setAnswers({ ...answers, [id]: e.target.value })} />
            <small id={id + '-count'}>{count} words · {count < 10 ? (10 - count) + ' more needed' : 'Minimum met ✓'}</small>
          </div>;
        })}
        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        <button className="theri-submit" disabled={!ready || busy}>{busy ? 'Saving…' : 'Submit & continue to TOMS →'}</button>
      </div>
    </form>
  </main>;
}
