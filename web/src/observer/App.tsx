import { useEffect, useMemo, useRef, useState } from 'react';
import type { Route } from '@shared/route';
import { LiveFeed, ReplayFeed, poses as getPoses, type Feed } from '../lib/feed';
import { loadRoute, fmtClock, fmtDist } from '../lib/geo';
import { strobeName, type LogEntry, type SimView } from '../lib/state';
import { Stage, type StageApi } from './Stage';
import type { Shot } from './camera';
import { PhoneFrame, PhoneScreen } from '../phone/PhoneScreen';
import { MuteToggle } from '../lib/MuteToggle';
import { playBuzzer } from '../lib/audio';
import './observer.css';

const SHOTS: { key: string; label: string; shot: (f: SimView) => Shot }[] = [
  { key: '1', label: 'Overview', shot: () => ({ kind: 'overview' }) },
  { key: '2', label: 'Range', shot: () => ({ kind: 'reveal' }) },
  { key: '3', label: 'Truck unit', shot: () => ({ kind: 'truck', orbitDeg: -38 }) },
  { key: '4', label: 'Follow B', shot: (v) => ({ kind: 'chase', id: v.run?.focus.targetId ?? 'CAR-B' }) },
  { key: '5', label: "B driver's view", shot: (v) => ({ kind: 'driver', id: v.run?.focus.targetId ?? 'CAR-B' }) },
  { key: '6', label: 'Follow A', shot: (v) => ({ kind: 'chase', id: v.run?.focus.relayId ?? 'CAR-A' }) },
  { key: '0', label: 'Free', shot: () => ({ kind: 'free' }) },
];

async function control(body: Record<string, unknown>) {
  const r = await fetch('/engine/api/control', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return r.json();
}
async function inject(body: Record<string, unknown>) {
  const r = await fetch('/engine/api/inject', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return r.json();
}

function useTick(feed: Feed | null, hz = 6) {
  const [, set] = useState(0);
  useEffect(() => {
    if (!feed) return;
    const id = setInterval(() => set((x) => x + 1), 1000 / hz);
    const off = feed.onChange(() => {});
    return () => { clearInterval(id); off(); };
  }, [feed, hz]);
}

export function ObserverApp() {
  const [route, setRoute] = useState<Route | null>(null);
  const [feed, setFeed] = useState<Feed | null>(null);
  const [err, setErr] = useState('');
  const [hidden, setHidden] = useState(new URLSearchParams(location.search).has('clean'));
  const [shotKey, setShotKey] = useState('1');
  const [phoneRx, setPhoneRx] = useState<string | null>('CAR-B');
  const [scenarios, setScenarios] = useState<{ id: string; title: string }[]>([]);
  const [runs, setRuns] = useState<{ runId: string; summary: any }[]>([]);
  const stage = useRef<StageApi | null>(null);

  useEffect(() => {
    loadRoute().then(setRoute);
    const q = new URLSearchParams(location.search);
    const rid = q.get('replay');
    if (rid) ReplayFeed.load(rid).then((f) => { setFeed(f); f.seek(f.t0 + Number(q.get('t') ?? 0) * 1000); }).catch((e) => setErr(String(e)));
    else setFeed(new LiveFeed());
    fetch('/engine/api/scenarios').then((r) => r.json()).then(setScenarios).catch(() => {});
    fetch('/engine/api/runs').then((r) => r.json()).then(setRuns).catch(() => {});
  }, []);
  useTick(feed);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'SELECT' || (e.target as HTMLElement)?.tagName === 'INPUT') return;
      if (e.key === 'h' || e.key === 'H') setHidden((h) => !h);
      const s = SHOTS.find((x) => x.key === e.key);
      if (s && feed) { setShotKey(s.key); stage.current?.director.go(s.shot(feed.view())); }
      if (e.key === ' ' && feed) { e.preventDefault(); togglePlay(); }
      if (e.key === 'p' || e.key === 'P') setPhoneRx((p) => (p ? null : 'CAR-B'));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // receiver buzzer sound (the selected receiver only), through the global mute gate
  const bz = phoneRx && feed ? feed.view().devices[phoneRx]?.beeps ?? [] : [];
  useBuzzer(bz[bz.length - 1], feed?.now() ?? 0, !!feed && (feed.kind === 'live' || !!(feed as ReplayFeed).playing));

  if (err) return <div className="obs-err">Could not open replay: {err}</div>;
  if (!route || !feed) return <div className="obs-loading cap">loading corridor data…</div>;

  const v = feed.view();
  const run = v.run;
  const t = feed.now();
  const elapsed = run ? (t - run.epochMs) / 1000 : 0;
  const ps = getPoses(feed);
  const replay = feed instanceof ReplayFeed ? feed : null;

  function togglePlay() {
    if (replay) { replay.playing ? replay.pause() : replay.play(replay.rate); return; }
    control({ action: run?.status === 'running' ? 'pause' : 'play' });
  }
  const goShot = (k: string) => { const s = SHOTS.find((x) => x.key === k)!; setShotKey(k); stage.current?.director.go(s.shot(v)); stage.current?.setOverlay({ callouts: s.shot(v).kind === 'truck' }); };

  return (
    <div className={`obs ${hidden ? 'clean' : ''}`}>
      <Stage feed={feed} route={route} initialShot={{ kind: 'overview' }} onApi={(a) => (stage.current = a)} overlay={{ callouts: shotKey === '3' }}
        padding={hidden ? { top: 44, bottom: 26, left: 0, right: 0 } : { top: 44, bottom: replay ? 90 : 26, left: 272, right: 360 }} />

      <header className="obs-top">
        <div className="brand"><b>TRUCKSHIELD</b><span>observer</span></div>
        <div className="obs-chips">
          <span className={`src ${feed.kind}`}><i />{feed.kind === 'live' ? `LIVE · local bus${(feed as LiveFeed).connected ? '' : ' (connecting)'}` : feed.label}</span>
          {run && <span className="src">{run.scenario} · seed {run.seed}</span>}
          {run && (
            <span className="src" title={run.devices.map((d) => `${d.id}: ${d.backend === 'wokwi-live' ? (d.hello ? 'LIVE WOKWI' : 'WOKWI NOT CONNECTED') : d.fallbackChosen ? 'FALLBACK (native shared core)' : 'LOCAL FW (native build of shared ESP32 core)'}${d.stale ? ' STALE' : ''}`).join(' | ')}>
              {run.devices.every((d) => d.backend === 'local-firmware' && !d.fallbackChosen && !d.stale)
                ? `${run.devices.length}× LOCAL FW`
                : run.devices.map((d) => `${d.id} ${d.backend === 'wokwi-live' ? (d.hello ? 'WOKWI' : 'WOKWI WAIT') : d.fallbackChosen ? 'FALLBACK' : 'LOCAL'}${d.stale ? ' STALE' : ''}`).join(' · ')}
            </span>
          )}
          <span className="src synthetic">radio sim</span>
          <span
            className={`src ${run?.traffic.source === 'tomtom-live' ? 'live' : 'synthetic'}`}
            title={run?.traffic.source === 'tomtom-live'
              ? `${run.traffic.provider ?? 'TomTom Traffic Flow API'} · ${run.traffic.detail} · fetched ${run.traffic.fetchedAt || '—'} · age ${run.traffic.cacheAgeS ?? 0}s / ${run.traffic.cacheTtlS ?? 300}s TTL (scales synthetic background speeds only)`
              : (run?.traffic.detail ?? 'Synthetic seeded night mix (not measured)')}
          >
            {run?.traffic.source === 'tomtom-live'
              ? `traffic TomTom ${Math.round(run.traffic.currentSpeed ?? 0)}/${Math.round(run.traffic.freeFlowSpeed ?? 0)} km/h · ${run.traffic.fetchedAt ? fmtClock(Date.parse(run.traffic.fetchedAt)) + ' IST' : ''} (${run.traffic.cacheAgeS ?? 0}s)`
              : 'traffic synthetic'}
          </span>
        </div>
        <MuteToggle compact />
        <div className="clock mono">
          <span>{fmtClock(t)} IST</span>
          <span className="dim">T{elapsed >= 0 ? '+' : ''}{elapsed.toFixed(1)} s{run ? ` / ${run.durationS} s` : ''}</span>
        </div>
      </header>

      {run && !replay && run.status === 'waiting-devices' && run.devices.some((d) => !d.hello) && (
        <div className="obs-wait" role="status">
          <b>Waiting for live boards</b>
          {run.devices.filter((d) => !d.hello).map((d) => (
            <span key={d.id} className="obs-wait-dev">
              <span className="mono">{d.id} · {d.backend === 'wokwi-live' ? 'expected from Wokwi, no hello yet' : 'starting local firmware'}</span>
              {d.backend === 'wokwi-live' && run.fallbackAllowed && (
                <button className="btn" onClick={() => control({ action: 'fallback', device: d.id })} title="Explicit operator choice. The device is then labelled FALLBACK everywhere.">
                  Use local firmware for {d.id} (labelled FALLBACK)
                </button>
              )}
            </span>
          ))}
        </div>
      )}

      <aside className="obs-rail">
        <section>
          <div className="cap">Scenario</div>
          <div className="title disp">{run?.title ?? '—'}</div>
          <p className="purpose">{run?.purpose}</p>
          {!replay && (
            <>
              <select value={run?.scenario ?? ''} onChange={(e) => control({ action: 'reset', scenario: e.target.value, autoplay: false })}>
                {scenarios.map((s) => <option key={s.id} value={s.id}>{s.id} — {s.title}</option>)}
              </select>
              <div className="row">
                <button className="btn primary" onClick={togglePlay}>{run?.status === 'running' ? 'Pause' : 'Play'}</button>
                <button className="btn" onClick={() => control({ action: 'step' })}>Step</button>
                <button className="btn" onClick={() => control({ action: 'reset', autoplay: false })}>Reset</button>
              </div>
              <div className="row">
                {[1, 2, 5, 0].map((s) => <button key={s} className={`btn ${run?.speed === s ? 'on' : ''}`} onClick={() => control({ action: 'speed', value: s })}>{s === 0 ? 'max' : `${s}×`}</button>)}
              </div>
              <div className="status mono">status {run?.status ?? '—'}</div>
            </>
          )}
          {replay && (
            <div className="row">
              <button className="btn primary" onClick={togglePlay}>{replay.playing ? 'Pause' : 'Play'}</button>
              {[0.5, 1, 4, 10].map((r) => <button key={r} className={`btn ${replay.rate === r ? 'on' : ''}`} onClick={() => replay.play(r)}>{r}×</button>)}
            </div>
          )}
        </section>
        <section>
          <div className="cap">Camera</div>
          <div className="shots">
            {SHOTS.map((s) => <button key={s.key} className={`btn ${shotKey === s.key ? 'on' : ''}`} onClick={() => goShot(s.key)}><span className="mono dim">{s.key}</span> {s.label}</button>)}
          </div>
        </section>
        {!replay && (
          <section>
            <div className="cap">Operator inputs (logged)</div>
            {run?.devices.filter((d) => d.role === 'truck').map((d) => (
              <button key={d.id} className="btn wide" onClick={() => inject({ type: 'button', device: d.id })}>Press hazard button · {d.id}</button>
            ))}
            {run?.devices.map((d) => (
              <div className="row tight" key={d.id}>
                <span className="mono small">{d.id} cell</span>
                {['auto', 'down', 'sms', 'data'].map((s) => <button key={s} className="btn mini" onClick={() => inject({ type: 'cell', device: d.id, state: s })}>{s}</button>)}
              </div>
            ))}
            <div className="row tight">
              <span className="mono small">radio loss</span>
              {[0, 5, 20, 50].map((l) => <button key={l} className={`btn mini ${run?.radio.lossPct === l ? 'on' : ''}`} onClick={() => inject({ type: 'radio', lossPct: l })}>{l}%</button>)}
            </div>
            <div className="row tight">
              <span className="mono small">light</span>
              <button className="btn mini" onClick={() => inject({ type: 'daylight', value: true })}>day</button>
              <button className="btn mini" onClick={() => inject({ type: 'daylight', value: false })}>night</button>
              <button className="btn mini" onClick={() => inject({ type: 'daylight', value: null })}>scenario</button>
            </div>
          </section>
        )}
        <section>
          <div className="cap">Other views</div>
          <div className="links">
            <a href="/patrol.html" target="_blank">Patrol presentation ↗</a>
            <a href={`/phone.html?rx=${run?.focus.targetId ?? 'CAR-B'}`} target="_blank">Phone PWA ↗</a>
            <a href="/compare.html" target="_blank">Matched comparison ↗</a>
            <a href="/director.html" target="_blank">Video director ↗</a>
          </div>
          {runs.length > 0 && (
            <select defaultValue="" onChange={(e) => e.target.value && (location.search = `?replay=${e.target.value}`)}>
              <option value="">Open a recorded run…</option>
              {runs.slice(0, 60).map((r) => <option key={r.runId} value={r.runId}>{r.runId} {r.summary ? `· ${r.summary.verdict}` : ''}</option>)}
            </select>
          )}
          {replay && <a className="links" href="/">← back to live</a>}
        </section>
        <div className="hint mono">H hide controls · 1–6 cameras · P phone · space play · M mute</div>
      </aside>

      <aside className="obs-side">
        <Devices view={v} poses={ps} />
        <Log entries={v.log} t={t} epoch={run?.epochMs ?? 0} />
      </aside>

      {phoneRx && (
        <div className="obs-phone">
          <div className="phone-cap"><span className="src">Paired phone · {phoneRx} · bridge simulated · buzzer audio: {phoneRx}</span>
            <span className="row">{['CAR-A', 'CAR-B'].map((id) => <button key={id} className={`btn mini ${phoneRx === id ? 'on' : ''}`} onClick={() => setPhoneRx(id)}>{id}</button>)}</span></div>
          <div className="phone-scale">
            <PhoneFrame scale={0.56}>
              <PhoneScreen rx={phoneRx} view={v} pose={ps.find((p) => p.id === phoneRx)} route={route} t={t} audio={feed.kind === 'live' || !!replay?.playing} />
            </PhoneFrame>
          </div>
        </div>
      )}

      {replay && <Scrubber feed={replay} view={v} />}
      <div className="obs-foot mono">Observer instrumentation (sim/*, obs/*, io/*, bridge/*) · LOCAL FW = native build of shared ESP32 core · not visible to patrol API · synthetic scenario</div>
    </div>
  );
}

function useBuzzer(b: { t: number; ms: number; hz: number } | undefined, now: number, playing: boolean) {
  const played = useRef<number>(-1);
  useEffect(() => {
    if (!b || b.t === played.current) return;
    played.current = b.t;
    // only beeps that are happening now (not history revealed by a seek); muted -> dropped, not queued
    if (playing && now - b.t >= -50 && now - b.t < 600) playBuzzer(b.ms, b.hz);
  }, [b?.t]);
}

function Devices({ view, poses }: { view: SimView; poses: ReturnType<typeof getPoses> }) {
  const ids = view.run?.devices.map((d) => d.id) ?? Object.keys(view.devices);
  return (
    <div className="devs">
      {ids.map((id) => {
        const d = view.devices[id];
        const p = poses.find((x) => x.id === id);
        const meta = view.run?.devices.find((x) => x.id === id);
        const cell = view.cell[id];
        return (
          <div className="dev" key={id}>
            <div className="dev-h">
              <span className="disp">{id}</span>
              <span className="mono dim">{meta?.role === 'truck' ? 'truck unit' : 'receiver'} · {p ? `${p.v.toFixed(0)} km/h` : ''}</span>
              {meta && (
                <span className={`src ${meta.backend === 'wokwi-live' ? (meta.hello ? 'live' : 'synthetic') : meta.fallbackChosen ? 'synthetic' : ''}`} style={{ fontSize: 10, padding: '1px 5px' }}>
                  {meta.backend === 'wokwi-live' ? (meta.hello ? 'LIVE WOKWI' : 'WOKWI WAIT') : meta.fallbackChosen ? 'FALLBACK' : 'LOCAL FW'}{meta.stale ? ' STALE' : ''}
                </span>
              )}
              <span className={`cell c${cell}`}>{['NO CELL', 'SMS', 'DATA'][cell ?? 2]}</span>
            </div>
            <div className="dev-b">
              <div className="oled mono">{(d?.display ?? ['', '', '', '']).map((l, i) => <div key={i}>{l || '\u00a0'}</div>)}</div>
              <div className="dev-io">
                {meta?.role === 'truck' ? (
                  <div className={`lamp ${d?.strobe ? 'on' : ''}`}><i />strobe {strobeName(d?.strobe ?? 0)}</div>
                ) : (
                  <>
                    <div className="lamp led"><i style={{ background: d?.led && d.led.some((x) => x > 0) ? `rgb(${d.led.join(',')})` : '#2a2e32' }} />LED</div>
                    <div className={`lamp ${d && d.beeps.length && view.t - d.beeps[d.beeps.length - 1].t < 400 ? 'on' : ''}`}><i />buzzer</div>
                  </>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function Log({ entries, t, epoch }: { entries: LogEntry[]; t: number; epoch: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const shown = entries.filter((e) => e.t <= t).slice(-80);
  useEffect(() => { ref.current?.scrollTo({ top: ref.current.scrollHeight }); }, [shown.length]);
  return (
    <div className="log">
      <div className="cap">Firmware & radio decisions</div>
      <div className="log-b" ref={ref}>
        {shown.map((e, i) => (
          <div key={i} className={`le ${e.tone}`}>
            <span className="mono dim">{((e.t - epoch) / 1000).toFixed(1).padStart(6)}</span>
            <span className="who disp">{e.who}</span>
            <span className="txt">{e.text}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function Scrubber({ feed, view }: { feed: ReplayFeed; view: SimView }) {
  const span = feed.t1 - feed.t0 || 1;
  const marks = useMemo(() => view.log.filter((e) => ['state', 'alert', 'mule', 'relay-cancel'].includes(e.kind)), [view.log.length]);
  return (
    <div className="scrub">
      <input type="range" min={0} max={span} step={100} value={feed.t - feed.t0} onChange={(e) => feed.seek(feed.t0 + Number(e.target.value))} />
      <div className="scrub-m">
        {marks.map((m, i) => <i key={i} className={m.tone} style={{ left: `${((m.t - feed.t0) / span) * 100}%` }} title={`${m.who}: ${m.text}`} />)}
      </div>
      <span className="mono dim">{fmtDist(0).replace('0 m', '')}</span>
    </div>
  );
}
