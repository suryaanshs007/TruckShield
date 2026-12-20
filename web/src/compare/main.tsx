import { createRoot } from 'react-dom/client';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Route } from '@shared/route';
import { DEFAULT_ASSUMPTIONS, kmh, toKmh, unwarned, warned, type Assumptions } from '@shared/physics';
import '../styles.css';
import './compare.css';
import { MuteToggle } from '../lib/MuteToggle';
import { loadRoute } from '../lib/geo';
import { CompareScene, makeSide, START_GAP, TRUCK_LATERAL } from './CompareScene';

interface Receipt { runId: string; distM: number; speedKmh: number; hop: number; recorded: boolean }

export function useReceipt(runParam: string | null): Receipt | null {
  const [r, setR] = useState<Receipt | null>(null);
  useEffect(() => {
    (async () => {
      let runId = runParam;
      if (!runId) {
        // newest relay-main run whose summary recorded Car B's first warning
        const runs = (await fetch('/engine/api/runs').then((x) => x.json()).catch(() => [])) as any[];
        for (const x of runs.filter((r) => r.runId.startsWith('relay-main-')).slice(0, 15)) {
          const s = await fetch(`/engine/api/runs/${x.runId}/summary`).then((y) => y.json()).catch(() => null);
          if (s?.warnings?.['CAR-B']) { runId = x.runId; break; }
        }
      }
      if (runId) {
        const s = await fetch(`/engine/api/runs/${runId}/summary`).then((x) => x.json()).catch(() => null);
        const w = s?.warnings?.['CAR-B'];
        if (w) { setR({ runId, distM: w.distM, speedKmh: w.speedKmh, hop: w.hop, recorded: true }); return; }
      }
      setR({ runId: 'none', distM: 2379, speedKmh: 80, hop: 1, recorded: false });
    })();
  }, [runParam]);
  return r;
}

function CompareApp() {
  const q = new URLSearchParams(location.search);
  const capture = q.has('capture');
  const receipt = useReceipt(q.get('run'));
  const [route, setRoute] = useState<Route | null>(null);
  const [wet, setWet] = useState(q.get('mu') === 'wet');
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(!capture);
  const canvas = useRef<HTMLCanvasElement>(null);
  const scene = useRef<CompareScene | null>(null);
  useEffect(() => { loadRoute().then(setRoute); }, []);

  const A: Assumptions = useMemo(() => ({ ...DEFAULT_ASSUMPTIONS, mu: wet ? 0.4 : 0.7 }), [wet]);
  const v0 = kmh(receipt?.speedKmh ?? 80);
  const receiptM = receipt?.distM ?? 2379;
  const base = useMemo(() => unwarned(v0, A), [v0, A]);
  const warn = useMemo(() => warned(v0, receiptM, A), [v0, receiptM, A]);
  const sides = useMemo(() => [makeSide('No warning', v0, receiptM, false, A), makeSide('Warned via relay', v0, receiptM, true, A)], [v0, receiptM, A]);
  const dur = Math.max(...sides.map((s) => (s.contactT ?? s.stopT ?? 0) + 2.5), 18.5);

  useEffect(() => {
    if (!route || !canvas.current || !receipt) return;
    scene.current = new CompareScene(canvas.current, route, sides);
    scene.current.render(t);
    (window as any).__compare = { setT: (x: number) => { setT(x); scene.current?.render(x); }, duration: dur };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route, receipt, sides]);
  useEffect(() => {
    if (!playing) return;
    let raf = 0, last = performance.now();
    const f = () => { const now = performance.now(); setT((x) => { const n = x + (now - last) / 1000; return n > dur + 2 ? 0 : n; }); last = now; raf = requestAnimationFrame(f); };
    raf = requestAnimationFrame(f);
    return () => cancelAnimationFrame(raf);
  }, [playing, dur]);
  useEffect(() => { scene.current?.render(t); }, [t]);

  if (!receipt) return null;
  const st = sides.map((_, i) => scene.current?.state(i, t));
  return (
    <div className={`cmp ${capture ? 'capture' : ''}`}>
      <canvas ref={canvas} className="cmp-canvas" />
      <header className="cmp-top">
        <div className="cmp-h disp">Matched comparison · {Math.round(receipt.speedKmh)} km/h initial · final {START_GAP} m gate</div>
        <span className="src">NH48 NB geometry (OSM) · physics {wet ? 'wet μ 0.4' : 'dry μ 0.7'}</span>
        <span className={`src ${receipt.recorded ? 'replay' : 'synthetic'}`}><i />{receipt.recorded ? `receipt from recorded run ${receipt.runId}` : 'receipt distance: default (no recorded run found)'}</span>
        {!capture && <MuteToggle compact />}
      </header>
      {sides.map((s, i) => {
        const o = st[i];
        const out = i === 0 ? base : warn;
        const slowRange = out.slowdownStartM !== null && out.slowdownEndM !== null
          ? `slowed ${Math.round(receipt.speedKmh)}→${toKmh(out.speedAtSightingMs).toFixed(0)} km/h (${Math.round(out.slowdownStartM)}→${Math.round(out.slowdownEndM)} m)`
          : 'full speed to 50 m';
        return (
          <div key={i} className={`cmp-side s${i}`}>
            <div className="cmp-label">
              <div className={`cap ${i ? 'amber' : ''}`}>{i
                ? `Warned · hop ${receipt.hop} at ${(receipt.distM / 1000).toFixed(2)} km (+${out.leadTimeGainedS.toFixed(1)} s notice) · enters ${START_GAP} m at ${toKmh(s.entrySpeedMs).toFixed(0)} km/h`
                : `No warning · enters ${START_GAP} m at ${toKmh(s.entrySpeedMs).toFixed(0)} km/h · sees truck at ${A.lowBeamVisibilityM} m`}</div>
              <div className="cmp-title disp">{s.label}</div>
            </div>
            <div className="cmp-read mono">
              <div><span>distance</span><b>{o ? (o.hit ? 'contact' : `${o.gap.toFixed(0)} m`) : '—'}</b></div>
              <div><span>speed</span><b>{o ? `${toKmh(o.v).toFixed(0)} km/h` : '—'}</b></div>
              <div><span>phase</span><b>{o ? (o.hit ? 'IMPACT' : o.v === 0 ? 'stopped' : o.braking ? 'braking' : o.reacting ? 'reacting' : 'cruising') : '—'}</b></div>
            </div>
            {o?.hit && <div className="cmp-out verm">IMPACT AT {toKmh(s.contactV).toFixed(0)} KM/H</div>}
            {o && !o.hit && o.v === 0 && <div className="cmp-out ok">STOPPED {(START_GAP - s.stopX).toFixed(1)} M SHORT</div>}
            <table className="cmp-tab mono">
              <tbody>
                <tr><td>first notice (from {Math.round(receipt.speedKmh)} km/h)</td><td>{i ? `${receipt.distM.toFixed(0)} m (+${out.leadTimeGainedS.toFixed(1)} s)` : `${A.lowBeamVisibilityM} m (low beam)`}</td></tr>
                <tr><td>speed at {START_GAP} m gate / {A.lowBeamVisibilityM} m sight</td><td>{toKmh(s.entrySpeedMs).toFixed(0)} / {toKmh(out.speedAtSightingMs).toFixed(0)} km/h · {slowRange}</td></tr>
                <tr><td>emergency brake start</td><td>{out.emergencyBrakeStartM.toFixed(1)} m from truck</td></tr>
                <tr><td>reaction {A.reactionS} s + braking v²/2μg</td><td>{out.reactionM.toFixed(1)} m + {out.brakingM.toFixed(1)} m = {out.stoppingM.toFixed(1)} m</td></tr>
                <tr><td>outcome (vs {A.lowBeamVisibilityM} m visible)</td><td className={out.impactMs > 0 ? 'verm' : 'ok'}>{out.impactMs > 0 ? `impact ${toKmh(out.impactMs).toFixed(0)} km/h` : `stops ${out.marginM.toFixed(1)} m short`}</td></tr>
              </tbody>
            </table>
          </div>
        );
      })}
      <footer className="cmp-foot mono">
        Zoomed final {START_GAP} m synced at {START_GAP} m gate (both start at {Math.round(receipt.speedKmh)} km/h at {receipt.distM.toFixed(0)} m; warned slows before gate) · reaction {A.reactionS} s · μ {A.mu} · low beam {A.lowBeamVisibilityM} m ·
        warned {A.warnedTargetKmh} km/h @ {A.warnedDecel} m/s² · intrudes {(3.5 + TRUCK_LATERAL + 1.25).toFixed(2)} m · strobe uncredited · kinematic model (docs/ASSUMPTIONS.md)
      </footer>
      {!capture && (
        <div className="cmp-ctl">
          <button className="btn primary" onClick={() => setPlaying((p) => !p)}>{playing ? 'Pause' : 'Play'}</button>
          <button className="btn" onClick={() => setT(0)}>Restart</button>
          <button className={`btn ${wet ? '' : 'on'}`} onClick={() => setWet(false)}>Dry</button>
          <button className={`btn ${wet ? 'on' : ''}`} onClick={() => setWet(true)}>Wet</button>
          <input type="range" min={0} max={dur} step={0.01} value={t} onChange={(e) => { setPlaying(false); setT(Number(e.target.value)); }} />
          <span className="mono dim">{t.toFixed(1)} s</span>
        </div>
      )}
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<CompareApp />);
