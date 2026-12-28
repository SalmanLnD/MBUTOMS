import { useCallback, useEffect, useState, useRef } from 'react';
import farewell from './sallu-farewell.mp3';
import invitation from './sallu-invitation.mp3';
import './sunset.css';

const MAP = 'https://www.google.com/maps/search/?api=1&query=Dawat+Mahal&query_place_id=ChIJWYLEbN_1qTsRq_7cLYKbE0M';

function App() {
  const [slide, setSlide] = useState(0);
  const [playback, setPlayback] = useState('idle');
  const audio = useRef(null);
  const main = useRef(null);
  const first = useRef(true);
  const wedding = slide === 1;
  const speaking = playback === 'playing';
  const stop = useCallback(() => {
    audio.current?.pause();
    audio.current = null;
    setPlayback('idle');
  }, []);
  const change = useCallback((next) => {
    stop();
    setSlide(next);
  }, [stop]);
  const speak = () => {
    if (audio.current) return stop();
    const clip = new Audio(wedding ? invitation : farewell);
    audio.current = clip;
    const finish = state => {
      // A previous play request can settle after a slide change or replay.
      if (audio.current !== clip) return;
      audio.current = null;
      setPlayback(state);
    };
    clip.onended = () => finish('idle');
    clip.onerror = () => finish('error');
    setPlayback('playing');
    clip.play().catch(() => finish('error'));
  };
  useEffect(() => () => audio.current?.pause(), []);
  useEffect(() => {
    const onKey = event => {
      if (event.altKey || event.ctrlKey || event.metaKey || ['INPUT','TEXTAREA'].includes(event.target?.tagName)) return;
      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        event.preventDefault();
        change(event.key === 'ArrowRight' ? 1 : 0);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [change]);
  useEffect(() => {
    if (!first.current) main.current?.focus({preventScroll: true});
    first.current = false;
    window.scrollTo({top: 0, behavior: 'instant'});
  }, [slide]);
  return (
    <div className={`sunset ${wedding ? 'sunset--wedding' : 'sunset--farewell'}`}>
      <div className="scene-grain" aria-hidden="true"/>
      <div className="scene-decoration" aria-hidden="true">
        {Array.from({length: 22}, (_, i) => <i key={i} style={{'--i': i, '--x': `${(i * 43 + 9) % 100}%`, '--y': `${(i * 31 + 13) % 95}%`}} />)}
      </div>
      <header className="sunset-header">
        <div className="wordmark"><img src="/toms.svg" alt="" width="32" height="32"/><span>TOMS</span></div>
        <button className="sound-button" type="button" onClick={speak}>
          <span aria-hidden="true" className="sound-symbol">{speaking ? '■' : '♪'}</span>
          <span aria-live="polite">{speaking ? 'Stop' : playback === 'error' ? 'Retry audio' : 'Listen to Sallu'}</span>
        </button>
      </header>
      <main key={slide} ref={main} tabIndex={-1} className="scene-main" aria-label={wedding ? 'Wedding invitation' : 'TOMS farewell'}>
        {!wedding ? <>
          <div className="farewell-stage">
            <div className="halo" aria-hidden="true"/>
            <div className="moon" aria-hidden="true"/>
            <div className="sad-sallu" role="img" aria-label="Sallu looking sad with folded hands">
              <div className="sad-sprite" />
            </div>
            <div className="stage-floor" aria-hidden="true"/>
          </div>
          <section className="farewell-dialog speech-card">
            <div className="speaker"><span/> Sallu</div>
            <h1>Bye-bye,<br/><em>my TOMS family.</em></h1>
            <div className="date-rule"><span/>TOMS closed on 28 December 2026<span/></div>
            <p>From your first class of the morning to the last tracker update at 6 PM, I loved being part of your day.</p>
            <p className="last-line">I'll miss you all. <span aria-hidden="true">♡</span></p>
          </section>
          <button className="primary-action" type="button" onClick={() => change(1)}>One last thing… <span aria-hidden="true">→</span></button>
        </> : <>
          <div className="wedding-card">
            <div className="wedding-ornament ornament-top" aria-hidden="true">✦</div>
            <section className="wedding-copy">
              <div className="speaker"><span/> Sallu</div>
              <p className="happy-lead">I do have some happy news, though!</p>
              <h1>You’re invited<br/><em>to my wedding!</em></h1>
              <div className="flourish" aria-hidden="true"><i/>✦<i/></div>
              <div className="couple-names">Salman <span>&amp;</span> Arshiya</div>
              <p className="blessing">Your presence and duas would mean the world to us.</p>
            </section>
            <div className="wedding-visual">
              <div className="arch" aria-hidden="true"/>
              <div className="arch-inner" aria-hidden="true"/>
              <div className="wedding-couple" role="img" aria-label="Sallu in an ivory sherwani beside his bride wearing a tomato-red saree" />
              <div className="wedding-platform" aria-hidden="true"/>
            </div>
            <div className="event-details">
              <div className="event-date"><span className="event-month">JANUARY</span><strong>03</strong><span>SUNDAY · 2027</span></div>
              <div className="event-info"><p>11:30 AM</p><h2>Dawat Mahal</h2><p>Pallapatti, Karur</p><a href={MAP} target="_blank" rel="noopener noreferrer" className="map-link">Get directions <span aria-hidden="true">↗</span></a></div>
              <a className="qr-link" href={MAP} target="_blank" rel="noopener noreferrer" aria-label="Open Dawat Mahal location in Google Maps"><img src="/images/sunset/dawat-mahal-qr.png" alt="QR code for the location of Dawat Mahal" width="132" height="132"/><span>Scan for location</span></a>
            </div>
            <div className="wedding-ornament ornament-bottom" aria-hidden="true">✦</div>
          </div>
          <button className="primary-action wedding-back" type="button" onClick={() => change(0)}><span aria-hidden="true">←</span> Back to farewell</button>
        </>}
      </main>
      <nav className="scene-navigation" aria-label="Choose message">
        <button type="button" onClick={() => change(0)} aria-current={!wedding ? 'step' : undefined} aria-label="Farewell"><span/>Farewell</button>
        <span className="nav-line" aria-hidden="true"/>
        <button type="button" onClick={() => change(1)} aria-current={wedding ? 'step' : undefined} aria-label={wedding ? "Wedding invitation" : "One last thing"}><span/>{wedding ? 'The invitation' : 'One last thing'}</button>
      </nav>
      <footer>With love, Sallu <span aria-hidden="true">♡</span></footer>
    </div>
  );
}
export default App;
