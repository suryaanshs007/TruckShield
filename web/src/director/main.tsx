// Product video director. One video clock drives everything: the recorded run (ReplayFeed seek), the
// 3D stage camera, the phone, the patrol view rebuilt from server records, and the matched comparison.
// Preview: plays in real time with controls. Capture (?capture): no controls; scripts/capture.mjs calls
// window.__director.renderAt(t) for each frame and screenshots it, so the video is frame-exact.
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Route } from '@shared/route';
import { DEFAULT_ASSUMPTIONS, kmh, toKmh, unwarned, warned } from '@shared/physics';
import { initialPhoneState, onBridge } from '@shared/phone-logic';
import '../styles.css';
import '../observer/observer.css';
import './director.css';
import { loadRoute, fmtClock } from '../lib/geo';
import { ReplayFeed, poses as getPoses } from '../lib/feed';
import { Stage, type StageApi } from '../observer/Stage';
import { PhoneFrame, PhoneScreen } from '../phone/PhoneScreen';
import { PatrolView, patrolAt, type Alert, type Incident } from '../patrol/PatrolApp';
import { CompareScene, makeSide, START_GAP } from '../compare/CompareScene';
import { buildTimeline, DURATION, rateLabel, scenarioS, segAt, videoTimeOf, type RunFacts, type Seg } from './timeline';
import { MuteToggle } from '../lib/MuteToggle';

const q = new URLSearchParams(location.search);
const RUN = q.get('run') ?? 'relay-main-s48-20261220-172830';
const CAPTURE = q.has('capture');

interface Loaded { route: Route; feed: ReplayFeed; summary: any; facts: RunFacts; details: Incident[]; alerts: Alert[] }

async function load(): Promise<Loaded> {
  const [route, feed, summary] = await Promise.all([
    loadRoute(),
    ReplayFeed.load(RUN),
    fetch(`/engine/api/runs/${RUN}/summary`).then((r) => r.json()),
  ]);
  const pp = (id: string) => summary.packetPaths.find((p: any) => p.device === id);
  const A = pp('CAR-A'), B = pp('CAR-B');
  const up = (summary.uploads ?? []).find((u: any) => u.device === 'CAR-A') ?? {};
  const alerts: Alert[] = summary.patrol?.alerts ?? [];
  const facts: RunFacts = {
    aDistM: summary.geometry.A.routeGapM, bDistM: summary.geometry.B.routeGapM, rangeM: summary.geometry.rangeM,
    aRxS: A.s, aRxDistM: A.distToTruckM_truth, aRelayS: B.hops[1].txS, bRxS: B.s, bRxDistM: B.distToTruckM_truth,
    bWarnDistM: summary.warnings['CAR-B'].distM, bSpeedKmh: summary.warnings['CAR-B'].speedKmh,
    uploadS: up.s ?? 178.9, heldS: up.s && up.heardS ? up.s - up.heardS : 112,
    alertS: alerts[0] ? (alerts[0].createdAtMs - summary.epochMs) / 1000 : null,
    ackS: alerts[0]?.acknowledgedAtMs ? (alerts[0].acknowledgedAtMs - summary.epochMs) / 1000 : null,
  };
  return { route, feed, summary, facts, details: summary.patrol?.details ?? [], alerts };
}

const ease = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const fade = (vt: number, a: number, b: number, f = 0.45) => Math.min(ease((vt - a) / f), ease((b - vt) / f));

function Director({ L }: { L: Loaded }) {
  const { route, feed, summary, facts } = L;
  const segs = useMemo(() => buildTimeline(facts), [facts]);
  const [vt, setVt] = useState(Number(q.get('t') ?? 0));
  const [playing, setPlaying] = useState(!CAPTURE && !q.has('paused'));
  const stage = useRef<StageApi | null>(null);
  const lastSeg = useRef<string>('');
  const probCanvas = useRef<HTMLCanvasElement>(null);
  const cmpCanvas = useRef<HTMLCanvasElement>(null);
  const prob = useRef<CompareScene | null>(null);
  const cmp = useRef<CompareScene | null>(null);
  const vtRef = useRef(vt);
  vtRef.current = vt;

  // matched physics (same module the compare page and docs use)
  const A = DEFAULT_ASSUMPTIONS;
  const v0 = kmh(facts.bSpeedKmh);
  const base = useMemo(() => unwarned(v0, A), [v0]);
  const warn = useMemo(() => warned(v0, facts.bWarnDistM, A), [v0, facts.bWarnDistM]);
  const sides = useMemo(() => [makeSide('No warning', v0, facts.bWarnDistM, false, A), makeSide('Warned via relay', v0, facts.bWarnDistM, true, A)], [v0, facts.bWarnDistM]);
  // With START_GAP = 200 m, warned stops at 16.62 s (dry) -> fits cleanly inside the 20 s compare segment with zero offset
  const stopT = sides[1].stopT ?? 20;
  const cmpOffset = Math.max(0, stopT + 1.6 - 20);

  useEffect(() => {
    if (!probCanvas.current || !cmpCanvas.current) return;
    prob.current = new CompareScene(probCanvas.current, route, [sides[0]]);
    cmp.current = new CompareScene(cmpCanvas.current, route, sides);
  }, [route, sides]);

  const seg = segAt(segs, vt);
  const sMs = summary.epochMs + scenarioS(seg, vt) * 1000;

  /** Apply video time to every renderer. Returns when the frame is drawn. */
  const apply = async (t: number, capture: boolean) => {
    const g = segAt(segs, t);
    if (g.kind === 'stage' && stage.current) {
      const st = stage.current;
      feed.seek(summary.epochMs + scenarioS(g, t) * 1000);
      if (lastSeg.current !== g.id) {
        // segments cut in the first frame when the shot has no transition; otherwise ease from the current camera
        st.director.go(g.shot!, Math.max(1, g.transMs ?? 0));
        if (!g.transMs) st.director.setProgress(1);
        lastSeg.current = g.id;
      }
      st.director.setProgress(g.transMs ? ((t - g.v0) * 1000) / g.transMs : 1);
      st.setOverlay({ callouts: !!g.callouts, ruler: g.id !== 'carb', arcs: true, tags: true });
      if (capture) await st.renderFrame(); else void st.renderFrame();
    } else {
      lastSeg.current = g.id;
    }
    if (g.kind === 'problem') prob.current?.render(Math.max(0, t - g.v0 - 0.3));
    if (g.kind === 'compare') cmp.current?.render(Math.max(0, t - g.v0 + cmpOffset));
  };

  // preview playback (wall clock)
  useEffect(() => {
    if (!playing) return;
    let raf = 0, last = performance.now();
    const tick = () => {
      const now = performance.now();
      const n = vtRef.current + (now - last) / 1000;
      last = now;
      const next = n >= DURATION ? 0 : n;
      setVt(next);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);
  useEffect(() => { if (!CAPTURE) void apply(vt, false); }, [vt]);

  // capture API + audio cue list
  useEffect(() => {
    (window as any).__director = {
      duration: DURATION,
      segments: segs.map(({ id, act, v0, v1, s0, s1, kicker }) => ({ id, act, v0, v1, s0, s1, kicker, rate: rateLabel(segs.find((x) => x.id === id)!) })),
      renderAt: async (t: number) => {
        flushSync(() => setVt(t));
        await apply(t, true);
        await new Promise((r) => requestAnimationFrame(() => r(null)));
      },
      cues: () => audioCues(L, segs),
    };
  });

  const ready = (api: StageApi) => { stage.current = api; api.ready.then(() => { (window as any).__directorReady = true; void apply(vtRef.current, false); }); };
  const v = feed.view();
  const ps = seg.kind === 'stage' ? getPoses(feed) : [];
  const act = seg.act;

  return (
    <div className={`dir ${CAPTURE ? 'capture' : ''}`}>
      <div className="dir-layer" style={{ opacity: seg.kind === 'stage' ? 1 : 0 }}>
        <Stage feed={feed} route={route} manualClock onApi={ready} initialShot={{ kind: 'overview' }}
          overlay={{ ruler: true, callouts: false, arcs: true, tags: true }}
          padding={seg.patrol ? { top: 120, bottom: 150, left: 330, right: 980 } : { top: 110, bottom: 150, left: 40, right: seg.phone ? 520 : 40 }} />
      </div>
      <canvas ref={probCanvas} className="dir-canvas" style={{ opacity: seg.kind === 'problem' ? 1 : 0 }} />
      <canvas ref={cmpCanvas} className="dir-canvas" style={{ opacity: seg.kind === 'compare' ? 1 : 0 }} />

      {seg.kind === 'problem' && <ProblemOverlay vt={vt} seg={seg} side={sides[0]} scene={prob.current} base={base} />}
      {seg.kind === 'compare' && <CompareOverlay vt={vt} seg={seg} sides={sides} scene={cmp.current} base={base} warn={warn} offset={cmpOffset} facts={facts} />}

      {seg.phone && (
        <div className="dir-phone" style={{ left: seg.phone.x, top: seg.phone.y, opacity: fade(vt, seg.v0, seg.v1, 0.6) }}>
          <div className="dir-phone-cap src synthetic"><i />Paired phone · {seg.phone.rx} · bridge simulated (stands in for BLE)</div>
          <div style={{ width: 417 * seg.phone.scale, height: 876 * seg.phone.scale }}>
            <PhoneFrame scale={seg.phone.scale}>
              <PhoneScreen rx={seg.phone.rx} view={v} pose={ps.find((p) => p.id === seg.phone!.rx)} route={route} t={feed.now()} />
            </PhoneFrame>
          </div>
        </div>
      )}
      {seg.receiver && <ReceiverMimic id={seg.receiver} view={v} vt={vt} seg={seg} />}
      <div className="dir-patrol" style={{ opacity: seg.patrol ? fade(vt, seg.v0, seg.v1, 0.6) : 0, visibility: seg.patrol ? 'visible' : 'hidden' }}>
        <PatrolView data={patrolAt(L.details, L.alerts, sMs)} mode="replay" connected t={sMs} compact />
      </div>

      {/* ---- chrome: act bar, view label, clocks and source labels (always visible). No captions/narration. ---- */}
      <header className="dir-top">
        <div className="dir-brand disp">TRUCKSHIELD</div>
        <div className="dir-acts">
          {(['PROBLEM', 'SOLUTION WORKING', 'IMPACT'] as const).map((a, i) => {
            const [a0, a1] = [[0, 20], [20, 90], [90, 120]][i];
            return (
              <div key={a} className={`dir-act ${act === a ? 'on' : ''}`} style={{ flex: a1 - a0 }}>
                <span className="cap">{a}</span>
                <b style={{ width: `${Math.max(0, Math.min(1, (vt - a0) / (a1 - a0))) * 100}%` }} />
              </div>
            );
          })}
        </div>
        {!CAPTURE && <MuteToggle compact />}
      </header>
      <div className={`dir-title ${seg.phone || seg.patrol ? 'narrow' : ''}`} style={{ opacity: fade(vt, seg.v0, seg.v1, 0.5) }}>
        <div className="cap amber">{seg.kicker}</div>
      </div>
      <footer className="dir-foot">
        {seg.kind === 'stage' ? (
          <>
            <span className="src replay"><i />REPLAY · recorded run {RUN}</span>
            <span className="mono dir-clock">{fmtClock(sMs)} IST · T+{scenarioS(seg, vt).toFixed(seg.s0 === seg.s1 ? 2 : 1)} s</span>
            <span className={`src ${rateLabel(seg) === 'PAUSED' ? 'synthetic' : ''}`}>{rateLabel(seg)}</span>
            {seg.skipNote && vt < seg.v0 + 3.2 && <span className="src synthetic">{seg.skipNote}</span>}
            <span className="dir-sp" />
            <span className="src">3 devices · LOCAL FIRMWARE (native build of shared core)</span>
            <span className="src synthetic">radio SIMULATED · {facts.rangeM} m range</span>
            <span className="src synthetic">traffic synthetic, seeded</span>
          </>
        ) : (
          <>
            <span className="src synthetic">kinematic model · shared/physics.ts · same formulas as the docs and tests</span>
            <span className="src">NH48 NB geometry © OpenStreetMap contributors</span>
            <span className="dir-sp" />
            <span className="src">{seg.kind === 'compare' ? `receipt distance from run ${RUN}` : 'assumptions: docs/ASSUMPTIONS.md'}</span>
          </>
        )}
      </footer>

      {!CAPTURE && (
        <div className="dir-ctl">
          <button className="btn primary" onClick={() => setPlaying((p) => !p)}>{playing ? 'Pause' : 'Play'}</button>
          <input type="range" min={0} max={DURATION} step={0.04} value={vt} onChange={(e) => { setPlaying(false); setVt(Number(e.target.value)); }} />
          <span className="mono">{vt.toFixed(1)} / {DURATION} s · {seg.id}</span>
        </div>
      )}
    </div>
  );
}

function ReceiverMimic({ id, view, vt, seg }: { id: string; view: any; vt: number; seg: Seg }) {
  const d = view.devices[id];
  const beeping = d && d.beeps.length && view.t - d.beeps[d.beeps.length - 1].t < 450 && view.t >= d.beeps[d.beeps.length - 1].t;
  return (
    <div className="dir-rx" style={{ opacity: fade(vt, seg.v0, seg.v1, 0.6) }}>
      <div className="cap">Car receiver {id} · firmware outputs</div>
      <div className="dev-b">
        <div className="oled mono">{(d?.display ?? ['', '', '', '']).map((l: string, i: number) => <div key={i}>{l || '\u00a0'}</div>)}</div>
        <div className="dev-io">
          <div className="lamp led"><i style={{ background: d?.led && d.led.some((x: number) => x > 0) ? `rgb(${d.led.join(',')})` : '#2a2e32' }} />RGB LED</div>
          <div className={`lamp ${beeping ? 'on' : ''}`}><i />buzzer{beeping ? ' · beeping' : ''}</div>
        </div>
      </div>
    </div>
  );
}

function ProblemOverlay({ vt, seg, side, scene, base }: { vt: number; seg: Seg; side: any; scene: CompareScene | null; base: ReturnType<typeof unwarned> }) {
  const t = Math.max(0, vt - seg.v0 - 0.3);
  const st = scene?.state(0, t);
  const hit = st?.hit;
  const gap = st?.gap ?? START_GAP;
  return (
    <>
      <div className="dir-read mono">
        <div><span>speed</span><b>{hit ? toKmh(side.contactV).toFixed(0) : st ? toKmh(st.v).toFixed(0) : '80'} km/h</b></div>
        <div><span>to truck</span><b>{hit ? 'contact' : `${gap.toFixed(0)} m`}</b></div>
        <div><span>driver</span><b>{hit ? 'impact' : gap > 50 ? 'cannot see it' : st?.braking ? 'braking' : 'reacting'}</b></div>
      </div>
      <StopBar visible={50} reaction={base.reactionM} braking={base.brakingM} gap={gap} show={gap <= 50 || !!hit} />
      {hit && <div className="dir-out verm" style={{ opacity: ease((t - side.contactT) / 0.25) }}>IMPACT AT {toKmh(side.contactV).toFixed(0)} KM/H</div>}
    </>
  );
}

/** Custom SVG: what the driver can see vs what stopping needs. Drawn to scale (px per metre). */
function StopBar({ visible, reaction, braking, gap, show }: { visible: number; reaction: number; braking: number; gap: number; show: boolean }) {
  const k = 9.5, W = (reaction + braking) * k + 40;
  return (
    <svg className="dir-stopbar" width={W} height={92} style={{ opacity: show ? 1 : 0.35 }}>
      <g transform="translate(10,18)">
        <text x={0} y={-4} className="sb-l">needs</text>
        <rect x={0} y={4} width={reaction * k} height={14} fill="#7d8c9a" />
        <rect x={reaction * k} y={4} width={braking * k} height={14} fill="#d49a2e" />
        <text x={4} y={34} className="sb-n">reaction {reaction.toFixed(0)} m</text>
        <text x={reaction * k + 4} y={34} className="sb-n">braking {braking.toFixed(0)} m</text>
        <line x1={visible * k} x2={visible * k} y1={-2} y2={56} stroke="#ece6d6" strokeDasharray="3 3" />
        <text x={visible * k + 5} y={54} className="sb-l">truck visible at {visible} m</text>
        {gap <= visible && <line x1={(visible - Math.max(0, gap)) * k} x2={(visible - Math.max(0, gap)) * k} y1={0} y2={22} stroke="#d64a2c" strokeWidth={2} />}
      </g>
    </svg>
  );
}

function CompareOverlay({ vt, seg, sides, scene, base, warn, offset, facts }: any) {
  const t = Math.max(0, vt - seg.v0 + offset);
  return (
    <>
      {sides.map((s: any, i: number) => {
        const st = scene?.state(i, t);
        const out = i === 0 ? base : warn;
        return (
          <div key={i} className={`dir-cside s${i}`}>
            <div className={`cap ${i ? 'amber' : ''}`}>{i
              ? `Warned at ${(facts.bWarnDistM / 1000).toFixed(2)} km (+${out.leadTimeGainedS.toFixed(1)} s) · enters ${START_GAP} m at ${toKmh(s.entrySpeedMs).toFixed(0)} km/h`
              : `No warning · enters ${START_GAP} m at ${toKmh(s.entrySpeedMs).toFixed(0)} km/h · sees truck at 50 m`}</div>
            <div className="disp dir-ch">{i ? 'With TruckShield' : 'Without'}</div>
            <div className="dir-cread mono">
              <span>{st ? toKmh(st.hit ? s.contactV : st.v).toFixed(0) : '—'} km/h{st?.hit ? ' at impact' : ''}</span>
              <span>{st ? (st.hit ? 'contact' : `${st.gap.toFixed(0)} m to truck`) : ''}</span>
            </div>
            {st?.hit && <div className="dir-out verm small">IMPACT {toKmh(s.contactV).toFixed(0)} KM/H</div>}
            {st && !st.hit && st.v === 0 && <div className="dir-out ok small">STOPPED {(START_GAP - s.stopX).toFixed(1)} M SHORT</div>}
            <table className="dir-ctab mono"><tbody>
              <tr><td>first notice / brake start</td><td>{i ? `${facts.bWarnDistM.toFixed(0)} m` : `50 m`} / {out.emergencyBrakeStartM.toFixed(1)} m</td></tr>
              <tr><td>speed at {START_GAP} m / 50 m</td><td>{toKmh(s.entrySpeedMs).toFixed(0)} / {toKmh(out.speedAtSightingMs).toFixed(0)} km/h</td></tr>
              <tr><td>stopping distance</td><td>{out.stoppingM.toFixed(1)} m vs 50 m</td></tr>
              <tr><td>outcome</td><td className={out.impactMs > 0 ? 'verm' : 'ok'}>{out.impactMs > 0 ? `impact ${toKmh(out.impactMs).toFixed(0)} km/h` : `${out.marginM.toFixed(1)} m to spare`}</td></tr>
            </tbody></table>
          </div>
        );
      })}
      <div className="dir-cnote mono">
        {[
          `final ${START_GAP} m synced at ${START_GAP} m gate`,
          `initial ${facts.bSpeedKmh.toFixed(0)} km/h at ${(facts.bWarnDistM / 1000).toFixed(2)} km`,
          `warned slowed 80→40 km/h (${Math.round(warn.slowdownStartM ?? 0)}→${Math.round(warn.slowdownEndM ?? 0)} m)`,
          `visible 50 m (low beam)`,
          `t_r 1.5 s`,
          `μ 0.7 dry`,
          `intrudes 1.45 m`,
          `strobe uncredited`,
          `kinematic model`,
        ].map((x) => <span key={x}>{x}</span>)}
      </div>
    </>
  );
}

/** Sound cues in video time: phone chimes (shared phone policy) and receiver buzzer beeps. No speech of any kind. */
export type Cue = { t: number; kind: 'chime' | 'clear-chime' | 'beep'; ms?: number; hz?: number; who?: string };
function audioCues(L: Loaded, segs: Seg[]): Cue[] {
  const cues: Cue[] = [];
  const all: any[] = (L.feed as any).events ?? [];
  for (const g of segs) {
    if (!g.phone && !g.receiver) continue;
    const rx = g.phone?.rx ?? g.receiver!;
    const inSeg = (ss: number) => g.s0 !== undefined && g.s1! > g.s0 && ss >= g.s0 && ss < g.s1!;
    let s = initialPhoneState([]);
    for (const e of all) {
      const ss = (e.t - L.summary.epochMs) / 1000;
      if (e.tp === `bridge/${rx}`) {
        const r = onBridge(s, e.p, e.p.tMs ?? e.t);
        s = r.state;
        if (!inSeg(ss)) continue;
        for (const fx of r.effects) if (fx.kind === 'chime' || fx.kind === 'clear-chime') cues.push({ t: videoTimeOf([g], ss)!, kind: fx.kind, who: rx });
      }
      if (g.receiver && e.tp === `io/${g.receiver}` && e.p.beep && inSeg(ss)) cues.push({ t: videoTimeOf([g], ss)!, kind: 'beep', ms: e.p.beep.ms, hz: e.p.beep.hz, who: g.receiver });
    }
  }
  return cues.sort((a, b) => a.t - b.t);
}

function Boot() {
  const [L, setL] = useState<Loaded | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => { load().then(setL).catch((e) => setErr(String(e))); }, []);
  if (err) return <div className="dir-err mono">Director could not load run {RUN}: {err}. Start the stack (scripts/start.sh) and record the hero run (scripts/seed.sh).</div>;
  if (!L) return <div className="dir-err mono">Loading recorded run {RUN}…</div>;
  return <Director L={L} />;
}

createRoot(document.getElementById('root')!).render(<Boot />);
