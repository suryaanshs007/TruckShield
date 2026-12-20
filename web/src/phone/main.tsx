// Phone PWA. Standalone page: on a real phone it fills the screen; on a desktop it shows the
// iPhone 15-size frame. Data: bridge/<receiver> (simulated BLE link from its paired receiver) and
// sim/truth for its own position (stands in for the phone's GPS). Client id prefix "phone-": the
// local broker lets it publish nothing except phone/*.
import { createRoot } from 'react-dom/client';
import { useEffect, useState } from 'react';
import type { Route } from '@shared/route';
import '../styles.css';
import { LiveFeed, ReplayFeed, poses, type Feed } from '../lib/feed';
import { loadRoute } from '../lib/geo';
import { PhoneFrame, PhoneScreen } from './PhoneScreen';
import { MuteToggle, useMuted } from '../lib/MuteToggle';
import { audio as gate } from '../lib/audio';

function PhoneApp() {
  const q = new URLSearchParams(location.search);
  const rx = q.get('rx') ?? 'CAR-B';
  const [route, setRoute] = useState<Route | null>(null);
  const [feed, setFeed] = useState<Feed | null>(null);
  const muted = useMuted();
  const [, tick] = useState(0);
  const small = window.innerWidth < 520;
  useEffect(() => {
    loadRoute().then(setRoute);
    const rid = q.get('replay');
    if (rid) ReplayFeed.load(rid).then((f) => { f.seek(f.t0 + Number(q.get('t') ?? 0) * 1000); if (q.has('play')) f.play(1); setFeed(f); });
    else setFeed(new LiveFeed({ prefix: 'phone', topics: [`bridge/${rx}`, 'sim/truth', 'sim/run', 'sim/reset'] }));
    const id = setInterval(() => tick((x) => x + 1), 100);
    if (import.meta.env.PROD && 'serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
    return () => clearInterval(id);
  }, []);
  if (!route || !feed) return null;
  const v = feed.view();
  const rxMeta = v.run?.devices.find((d) => d.id === rx);
  const rxBackendLabel = !rxMeta ? null
    : rxMeta.backend === 'wokwi-live'
      ? (rxMeta.hello ? 'LIVE WOKWI' : 'WOKWI WAIT')
      : rxMeta.fallbackChosen ? 'FALLBACK (local core)' : 'LOCAL FW';
  const screen = <PhoneScreen rx={rx} view={v} pose={poses(feed).find((p) => p.id === rx)} route={route} t={feed.now()} audio={feed.kind === 'live' || (feed as ReplayFeed).playing} />;
  return (
    <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', background: '#111315' }}>
      {small ? <div style={{ position: 'absolute', inset: 0 }}>{screen}</div> : (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14 }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'center' }}>
            <span className={`src ${feed.kind}`}><i />{feed.kind === 'live' ? 'LIVE · local bridge (simulated BLE)' : feed.label}</span>
            <span className="src">receiver {rx}</span>
            {rxBackendLabel && <span className={`src ${rxMeta?.backend === 'wokwi-live' && rxMeta.hello ? 'live' : rxMeta?.fallbackChosen || (rxMeta?.backend === 'wokwi-live' && !rxMeta.hello) ? 'synthetic' : ''}`}>{rxBackendLabel}{rxMeta?.stale ? ' STALE' : ''}</span>}
            <MuteToggle compact />
            {!gate.unlocked && !muted && (
              <button className="btn primary" style={{ height: 26, padding: '0 9px', fontSize: 11 }}
                onClick={() => { gate.unlock(); tick((x) => x + 1); }}>
                Enable alert sounds
              </button>
            )}
          </div>
          <PhoneFrame>{screen}</PhoneFrame>
        </div>
      )}
      {small && (
        <div style={{ position: 'absolute', top: 138, left: 12, right: 12, zIndex: 30, display: 'flex', justifyContent: 'space-between', alignItems: 'center', pointerEvents: 'none' }}>
          <div style={{ pointerEvents: 'auto' }}>
            {!gate.unlocked && !muted && (
              <button className="btn primary" style={{ height: 26, padding: '0 9px', fontSize: 11 }}
                onClick={() => { gate.unlock(); tick((x) => x + 1); }}>
                Enable sounds
              </button>
            )}
          </div>
          <div style={{ pointerEvents: 'auto' }}><MuteToggle compact /></div>
        </div>
      )}
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<PhoneApp />);
