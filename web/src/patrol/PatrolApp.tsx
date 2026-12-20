// Highway-patrol presentation. Data boundary: ONLY the Spring Boot cloud API (REST + STOMP). It never
// connects to the simulator bus, radio log or vehicle positions. Replay mode rebuilds the same view
// from the server records captured at the end of a recorded run (labelled REPLAY).
import { useEffect, useMemo, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import { Client } from '@stomp/stompjs';
import { baseStyle } from '../map/style';
import { fmtClock } from '../lib/geo';
import './patrol.css';
import { MuteToggle } from '../lib/MuteToggle';

export interface Incident {
  eventId: string; state: string; classification: string; revision: number; lat: number; lon: number;
  detectedAtMs: number; firstReceivedAtMs: number; lastReceivedAtMs: number; clearedAtMs: number | null;
  firstSource: string; firstReporter: string; dark: boolean; manual: boolean; jam: boolean; reportCount: number; reporters: string[];
  sourcePseudo?: string;
  reports?: { revision: number; state: string; source: string; reporterId: string; receivedAtMs: number; uploadAtMs?: number; applied: string; queued: boolean }[];
}
export interface Alert { id: number; eventId: string; kind: string; message: string; acknowledgedBy: string | null; createdAtMs: number; acknowledgedAtMs: number | null }

export interface PatrolData { incidents: Incident[]; alerts: Alert[]; serverTimeMs?: number }

const dur = (ms: number) => { const s = Math.round(ms / 1000); return s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`; };
const KIND: Record<string, string> = { NEW_HAZARD: 'New hazard', LATE_REPORT: 'Late report · data mule', PATROL_ALERT: 'Unattended 15 min' };
const SRC: Record<string, string> = { MULE: 'paired phone of a passing car (data mule)', DIRECT: 'truck unit cellular', SMS: 'truck unit SMS fallback' };

/** Rebuild what the server showed at scenario time t from its final records (replay). */
export function patrolAt(details: Incident[], alerts: Alert[], t: number): PatrolData {
  const incidents: Incident[] = [];
  for (const d of details) {
    const reps = (d.reports ?? []).filter((r) => r.receivedAtMs <= t).sort((a, b) => a.receivedAtMs - b.receivedAtMs);
    if (!reps.length) continue;
    const applied = reps.filter((r) => r.applied === 'applied' || r.applied === 'created');
    const last = applied[applied.length - 1] ?? reps[reps.length - 1];
    const cleared = d.clearedAtMs !== null && d.clearedAtMs <= t;
    incidents.push({
      ...d, revision: last.revision, state: cleared ? 'CLEARED' : last.state, classification: cleared ? 'CLEARED' : d.classification === 'CLEARED' ? last.state : d.classification,
      lastReceivedAtMs: reps[reps.length - 1].receivedAtMs, reportCount: reps.length, reporters: [...new Set(reps.map((r) => r.reporterId))], clearedAtMs: cleared ? d.clearedAtMs : null,
    });
  }
  const al = alerts.filter((a) => a.createdAtMs <= t).map((a) => (a.acknowledgedAtMs && a.acknowledgedAtMs > t ? { ...a, acknowledgedAtMs: null, acknowledgedBy: null } : a));
  return { incidents, alerts: al, serverTimeMs: t };
}

export function PatrolView({ data, mode, connected, onAck, t, compact }: { data: PatrolData; mode: 'live' | 'replay'; connected: boolean; onAck?: (id: number) => void; t: number; compact?: boolean }) {
  const mapBox = useRef<HTMLDivElement>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const markers = useRef(new Map<string, maplibregl.Marker>());
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (!mapBox.current) return;
    const m = new maplibregl.Map({ container: mapBox.current, style: baseStyle(true), center: [77.302, 13.174], zoom: 12.2, attributionControl: { compact: false }, fadeDuration: 0, canvasContextAttributes: { preserveDrawingBuffer: true } } as any);
    map.current = m;
    const ro = new ResizeObserver(() => m.resize());
    ro.observe(mapBox.current);
    m.on('load', () => { m.resize(); setLoaded(true); });
    return () => { ro.disconnect(); m.remove(); };
  }, []);
  useEffect(() => {
    const m = map.current;
    if (!m || !loaded) return;
    const seen = new Set<string>();
    for (const i of data.incidents) {
      seen.add(i.eventId);
      let mk = markers.current.get(i.eventId);
      if (!mk) {
        const el = document.createElement('div');
        el.className = 'pt-marker';
        mk = new maplibregl.Marker({ element: el }).setLngLat([i.lon, i.lat]).addTo(m);
        markers.current.set(i.eventId, mk);
        m.easeTo({ center: [i.lon, i.lat], zoom: 13.2, duration: compact ? 0 : 900 });
      }
      const el = mk.getElement();
      el.classList.toggle('cleared', i.state === 'CLEARED');
      el.classList.toggle('jam', i.classification === 'JAM' || i.classification === 'QUEUE');
      mk.getElement().innerHTML = `<i></i><span>${i.classification}</span>`;
    }
    for (const [id, mk] of markers.current) if (!seen.has(id)) { mk.remove(); markers.current.delete(id); }
  }, [data, loaded]);

  const open = data.alerts.filter((a) => !a.acknowledgedAtMs);
  const byEvent = useMemo(() => new Map(data.incidents.map((i) => [i.eventId, i])), [data]);
  return (
    <div className={`pt ${compact ? 'compact' : ''}`}>
      <header className="pt-top">
        <div className="pt-brand"><b>HIGHWAY PATROL</b><span>NH48 · Nelamangala – Dobbaspet sector</span></div>
        <span className={`src ${mode}`}><i />{mode === 'live' ? `CLOUD API · Spring REST + STOMP ${connected ? '' : '(connecting)'}` : 'REPLAY · recorded server records'}</span>
        <span className="src dim">no access to vehicles, radio or simulator</span>
        {!compact && <MuteToggle compact />}
        <div className="pt-clock mono">{fmtClock(t)} IST</div>
      </header>
      <div className="pt-body">
        <div className="pt-map" ref={mapBox} />
        <section className="pt-list">
          <div className="pt-sec cap">Alerts · {open.length} open</div>
          {data.alerts.length === 0 && <div className="pt-empty">No reports received from this sector.<br /><span className="dim">Units in coverage gaps report later through paired phones or SMS.</span></div>}
          {[...data.alerts].sort((a, b) => b.createdAtMs - a.createdAtMs).map((a) => {
            const i = byEvent.get(a.eventId);
            return (
              <article key={a.id} className={`pt-card ${a.acknowledgedAtMs ? 'acked' : ''}`}>
                <div className="pt-kind">{KIND[a.kind] ?? a.kind}</div>
                <div className="pt-title disp">{i?.classification === 'CLEARED' ? 'Stopped truck — now cleared' : i?.manual ? 'Breakdown reported by driver' : 'Unlit truck stopped on shoulder'}</div>
                {i && (
                  <dl className="pt-times">
                    <dt>Detected</dt><dd className="mono">{fmtClock(i.detectedAtMs)} <span className="dim">truck firmware clock</span></dd>
                    <dt>First received</dt><dd className="mono">{fmtClock(i.firstReceivedAtMs)} <span className="dim">+{dur(i.firstReceivedAtMs - i.detectedAtMs)}</span></dd>
                    <dt>Via</dt><dd>{SRC[i.firstSource] ?? i.firstSource}{i.firstReporter ? ` · ${i.firstReporter}` : ''}</dd>
                    <dt>Location</dt><dd className="mono">{i.lat.toFixed(5)}, {i.lon.toFixed(5)} · NB left shoulder</dd>
                    <dt>Status</dt><dd><b className={i.state === 'CLEARED' ? 'ok' : 'verm'}>{i.state}</b> · rev {i.revision} · {i.reportCount} report{i.reportCount > 1 ? 's' : ''} ({i.reporters.join(', ')}){i.dark ? ' · dark' : ''}{i.jam ? ' · possible jam' : ''}</dd>
                    {i.clearedAtMs && <><dt>Cleared</dt><dd className="mono">{fmtClock(i.clearedAtMs)}</dd></>}
                  </dl>
                )}
                <div className="pt-actions">
                  {a.acknowledgedAtMs
                    ? <span className="pt-acked mono">Acknowledged by {a.acknowledgedBy} at {fmtClock(a.acknowledgedAtMs)}</span>
                    : <button className="btn primary" disabled={!onAck} onClick={() => onAck?.(a.id)}>Acknowledge · dispatch unit</button>}
                  <span className="mono dim">alert #{a.id} · {fmtClock(a.createdAtMs)}</span>
                </div>
              </article>
            );
          })}
        </section>
      </div>
    </div>
  );
}

export function PatrolApp() {
  const q = new URLSearchParams(location.search);
  const replayId = q.get('replay');
  const [data, setData] = useState<PatrolData>({ incidents: [], alerts: [] });
  const [connected, setConnected] = useState(false);
  const [t, setT] = useState(Date.now());
  const officer = q.get('officer') ?? 'patrol-unit-7';

  const refresh = async () => {
    const [inc, al, st] = await Promise.all([
      fetch('/server/api/incidents').then((r) => r.json()),
      fetch('/server/api/alerts').then((r) => r.json()),
      fetch('/server/api/status').then((r) => r.json()),
    ]);
    const details = await Promise.all((inc as Incident[]).map((i) => fetch(`/server/api/incidents/${i.eventId}`).then((r) => r.json())));
    setData({ incidents: details, alerts: al, serverTimeMs: st.serverTimeMs });
    if (st.serverTimeMs) setT(st.serverTimeMs);
  };

  useEffect(() => {
    if (replayId) {
      // replay: server records captured by the analyzer at the end of the run
      fetch(`/engine/api/runs/${replayId}/summary`).then((r) => r.json()).then((s) => {
        const details: Incident[] = s.patrol?.details ?? s.patrol?.incidents ?? [];
        const alerts: Alert[] = s.patrol?.alerts ?? [];
        const t0 = s.epochMs + Number(q.get('t') ?? 300) * 1000;
        setT(t0);
        setData(patrolAt(details, alerts, t0));
        (window as any).__patrolSeek = (tt: number) => { setT(tt); setData(patrolAt(details, alerts, tt)); };
      });
      return;
    }
    refresh().catch(() => {});
    const c = new Client({
      brokerURL: `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/server/ws`,
      reconnectDelay: 2000,
      onConnect: () => {
        setConnected(true);
        for (const topic of ['/topic/hazards', '/topic/alerts', '/topic/reset', '/topic/status']) c.subscribe(topic, () => { refresh().catch(() => {}); });
      },
      onWebSocketClose: () => setConnected(false),
    });
    c.activate();
    const id = setInterval(() => refresh().catch(() => {}), 10000);
    return () => { c.deactivate(); clearInterval(id); };
  }, []);

  const ack = async (id: number) => {
    await fetch(`/server/api/alerts/${id}/ack`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ by: officer }) });
    refresh();
  };
  return <PatrolView data={data} mode={replayId ? 'replay' : 'live'} connected={connected || !!replayId} onAck={replayId ? undefined : ack} t={t} />;
}
