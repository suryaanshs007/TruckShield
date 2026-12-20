// Run analyzer: derives evidence ONLY from recorded streams (firmware obs, radio deliveries, truth,
// cloud uploads) and, when reachable, from the patrol API. Produces summary.json with explicit checks.
import fs from 'node:fs';
import path from 'node:path';
import { CFG } from './config';

export interface Ev { w: number; tp: string; t?: number; p: any }
interface Check { id: string; desc: string; pass: boolean | null; detail: string }

const pct = (a: number[], q: number) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(q * (s.length - 1) + 0.5))];
};
const fmtS = (t: number, epoch: number) => +((t - epoch) / 1000).toFixed(2);

export function loadEvents(runDir: string): Ev[] {
  const f = path.join(runDir, 'events.jsonl');
  return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

export async function analyze(runDir: string, opts: { queryServer?: boolean } = {}) {
  const evs = loadEvents(runDir);
  const runs = evs.filter((e) => e.tp === 'sim/run').map((e) => e.p);
  const meta = runs[runs.length - 1];
  if (!meta) throw new Error('no run meta');
  const epoch = meta.epochMs as number;
  const range = meta.radio.rangeM as number;
  const focus = meta.focus as { truckId: string; relayId?: string; targetId?: string };
  const T = focus.truckId, A = focus.relayId, B = focus.targetId;
  const S = (t: number) => fmtS(t, epoch);

  // ---- truth tracks
  const track = new Map<string, { t: number; nb: number; ch: number; cw: string; lat: number; lon: number; v: number }[]>();
  for (const e of evs) {
    if (e.tp !== 'sim/truth') continue;
    for (const v of e.p.vehicles) {
      if (!v.e || v.bg) continue;
      if (!track.has(v.id)) track.set(v.id, []);
      track.get(v.id)!.push({ t: e.p.t, nb: v.nb, ch: v.ch, cw: v.cw, lat: v.lat, lon: v.lon, v: v.v });
    }
  }
  const at = (id: string | undefined, t: number) => {
    const tr = id ? track.get(id) : undefined;
    if (!tr?.length) return null;
    let best = tr[0];
    for (const p of tr) { if (p.t <= t) best = p; else break; }
    return best;
  };
  const hav = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => {
    const R = 6371008.8, D = Math.PI / 180;
    const dp = (b.lat - a.lat) * D, dl = (b.lon - a.lon) * D;
    const h = Math.sin(dp / 2) ** 2 + Math.cos(a.lat * D) * Math.cos(b.lat * D) * Math.sin(dl / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  };

  const obsOf = (dev: string | undefined, kind: string) => (dev ? evs.filter((e) => e.tp === `obs/${dev}/${kind}`).map((e) => e.p) : []);
  const radio = (kind: string) => evs.filter((e) => e.tp === `obs/radio/${kind}`).map((e) => e.p);
  // first driver warning delivered to each paired phone over the (simulated) local bridge:
  // distance, own speed and hop at that moment (used by the matched comparison)
  const warnings: Record<string, { s: number; tMs: number; distM: number; speedKmh: number; hop: number; state: string }> = {};
  for (const e of evs) {
    if (!e.tp.startsWith('bridge/') || e.p?.type !== 'alert') continue;
    const id = e.tp.split('/')[1];
    if (!warnings[id]) warnings[id] = { s: (e.p.tMs - epoch) / 1000, tMs: e.p.tMs, distM: e.p.distM, speedKmh: e.p.speedKmh, hop: e.p.hop, state: e.p.state };
  }
  const timeline: { s: number; who: string; what: string; detail: string }[] = [];
  const tl = (t: number, who: string, what: string, detail = '') => timeline.push({ s: S(t), who, what, detail });

  // ---- truck decisions
  const states = obsOf(T, 'state');
  for (const s of states) tl(s.t, T, `state ${s.from} -> ${s.to}`, `${s.reason}; event ${s.eventId} rev ${s.revision}`);
  const strobe = obsOf(T, 'strobe');
  for (const s of strobe) tl(s.t, T, `strobe ${s.name}`);
  const txs = obsOf(T, 'radio-tx');
  const firstTx = txs[0];
  const geometry: any = { rangeM: range };
  if (firstTx) {
    const tp = at(T, firstTx.t)!;
    geometry.firstTx = { s: S(firstTx.t), eventId: firstTx.eventId, state: firstTx.state, revision: firstTx.revision };
    for (const [k, id] of [['A', A], ['B', B]] as const) {
      const p = at(id, firstTx.t);
      if (p && tp) geometry[k] = { id, routeGapM: Math.round(tp.nb - p.nb), straightLineM: Math.round(hav(p, tp)), speedKmh: p.v };
    }
  }

  // ---- radio
  const deliveries = radio('deliver');
  const radioStats = {
    tx: radio('tx').length, delivered: deliveries.length, outOfRange: radio('out-of-range').length,
    dropped: radio('drop').length, collisions: radio('collision').length,
    faults: deliveries.filter((d) => d.fault).length,
  };
  // ---- per receiver first accepted receipt and the packet path that carried it
  const receivers = (meta.devices as any[]).filter((d) => d.role === 'receiver').map((d) => d.id);
  const paths: any[] = [];
  const verdicts: Record<string, Record<string, number>> = {};
  for (const r of receivers) {
    const rx = obsOf(r, 'radio-rx');
    verdicts[r] = {};
    for (const x of rx) verdicts[r][x.verdict] = (verdicts[r][x.verdict] ?? 0) + 1;
    const first = rx.find((x) => String(x.verdict).startsWith('accepted') && x.state !== 'CLEARED');
    if (!first) { paths.push({ device: r, received: false }); continue; }
    // reconstruct hops: delivery to r for this event/seq at ~first.t, then upstream deliveries
    const hops: any[] = [];
    let cur = deliveries.filter((d) => d.to === r && d.eventId === first.eventId && d.seq === first.seq && d.hop === first.hop && d.rxT <= first.t + 1).pop();
    let guard = 0;
    while (cur && guard++ < 6) {
      hops.unshift({ from: cur.from, to: cur.to, txS: S(cur.txT), rxS: S(cur.rxT), distAtTxM: cur.distAtTxM, latencyMs: cur.latencyMs, hop: cur.hop });
      if (cur.hop === 0) break;
      const sender = cur.from;
      const c2 = cur;
      cur = deliveries.filter((d) => d.to === sender && d.eventId === c2.eventId && d.seq === c2.seq && d.hop === c2.hop - 1 && d.rxT <= c2.txT + 1).pop();
    }
    const tp = at(T, first.t), rp = at(r, first.t);
    const truthDist = tp && rp ? Math.round(hav(tp, rp)) : null;
    const alertStart = obsOf(r, 'alert-start')[0];
    paths.push({
      device: r, received: true, s: S(first.t), eventId: first.eventId, state: first.state, revision: first.revision,
      hop: first.hop, distToTruckM_truth: truthDist, routeGapM: tp && rp ? Math.round(tp.nb - rp.nb) : null,
      distToTruckM_fw: first.distToHazardM, outsideDirectRange: truthDist !== null ? truthDist > range : null,
      endToEndMs: hops.length ? Math.round((hops[hops.length - 1].rxS - hops[0].txS) * 1000) : null, hops,
      alert: alertStart ? { s: S(alertStart.t), forwardDistM: alertStart.forwardDistM, state: alertStart.state, why: alertStart.why } : null,
    });
    tl(first.t, r, `first hazard receipt (hop ${first.hop})`, `${truthDist} m from truck; event ${first.eventId} ${first.state}`);
    if (alertStart) tl(alertStart.t, r, 'driver alert start', `${alertStart.forwardDistM} m ahead; ${alertStart.why}`);
    for (const x of obsOf(r, 'alert-end')) tl(x.t, r, 'alert end', x.reason);
    for (const x of obsOf(r, 'relay-tx')) if (x.seq === 1 || x.state === 'CLEARED') tl(x.t, r, `relay tx hop ${x.hop}`, `${x.state} seq ${x.seq}`);
    for (const x of obsOf(r, 'mule-upload')) tl(x.t, r, 'mule upload via paired phone', `event ${x.eventId} rev ${x.revision}, held ${(x.heldMs / 1000).toFixed(1)} s`);
    for (const x of obsOf(r, 'uplink')) tl(x.t, r, `paired phone uplink ${x.uplink ? 'UP' : 'DOWN'}`);
  }
  const relayStats: Record<string, any> = {};
  for (const r of receivers) {
    relayStats[r] = {
      scheduled: obsOf(r, 'relay-scheduled').length, sent: obsOf(r, 'relay-tx').length,
      cancelled: obsOf(r, 'relay-cancel').length, skipped: obsOf(r, 'relay-skip').length,
    };
  }
  // latency from original tx to acceptance per receiver (all accepted packets)
  const latencies: Record<string, number[]> = {};
  for (const r of receivers) latencies[r] = obsOf(r, 'radio-rx').filter((x) => String(x.verdict).startsWith('accepted')).map((x) => x.ageMs);

  // ---- cloud
  const cloud = evs.filter((e) => e.tp.startsWith('v1/'));
  const firstCloud = cloud[0];
  const uploads = evs.filter((e) => e.tp.startsWith('v1/mule/')).map((e) => ({ s: S(e.p.uploadMs), device: e.p.receiverId, eventId: e.p.eventId, revision: e.p.revision, state: e.p.state, detectedS: S(e.p.detectedAtMs), heardS: S(e.p.heardAtMs) }));
  const truckStatus = evs.filter((e) => /^v1\/trucks\/.+\/status$/.test(e.tp)).map((e) => e.p);
  const violations = evs.filter((e) => e.tp.endsWith('/violation')).map((e) => e.p);
  for (const e of evs) if (e.tp === 'obs/engine/cell') tl(e.p.t, e.p.device, `cell ${['DOWN', 'SMS', 'DATA'][e.p.state]}`, e.p.by);

  // ---- patrol (server) view
  let patrol: any = { queried: false };
  if (opts.queryServer === false) {
    // offline re-analysis: the server now holds a later run, so keep the snapshot taken when this run ended
    const prev = path.join(runDir, 'summary.json');
    if (fs.existsSync(prev)) { try { patrol = JSON.parse(fs.readFileSync(prev, 'utf8')).patrol ?? patrol; } catch { /* keep default */ } }
    if (!patrol.queried) patrol = { queried: false, error: 'offline re-analysis (no stored server snapshot)' };
  } else {
    try {
      const r = await fetch(`${CFG.serverUrl}/api/incidents`, { signal: AbortSignal.timeout(3000) });
      if (r.ok) {
        const list = (await r.json()) as any[];
        const mine = firstTx ? list.filter((i) => i.eventId === firstTx.eventId) : [];
        const ar = await fetch(`${CFG.serverUrl}/api/alerts`, { signal: AbortSignal.timeout(3000) });
        const alerts = ar.ok ? ((await ar.json()) as any[]) : [];
        // full server records (reports with receive times, alerts with ack times) so the patrol view can be replayed
        const details: any[] = [];
        for (const i of list) {
          const dr = await fetch(`${CFG.serverUrl}/api/incidents/${encodeURIComponent(i.eventId)}`, { signal: AbortSignal.timeout(3000) });
          if (dr.ok) details.push(await dr.json());
        }
        patrol = { queried: true, totalIncidents: list.length, forEvent: mine.length, incident: mine[0] ?? null, incidents: list, alerts, details };
      } else patrol = { queried: false, error: `HTTP ${r.status}` };
    } catch (e) { patrol = { queried: false, error: 'server unreachable' }; }
  }

  // ---- clearance
  const clearTx = txs.find((x) => x.state === 'CLEARED');
  const clearance = clearTx ? {
    s: S(clearTx.t),
    receivers: receivers.map((r) => {
      const c = obsOf(r, 'radio-rx').find((x) => x.state === 'CLEARED' && String(x.verdict).startsWith('accepted'));
      return { device: r, s: c ? S(c.t) : null, hop: c?.hop ?? null };
    }),
  } : null;

  // ---- checks
  const checks: Check[] = [];
  const add = (id: string, desc: string, pass: boolean | null, detail: string) => checks.push({ id, desc, pass, detail });
  const toState = (to: string, id = T) => obsOf(id, 'state').find((s) => s.to === to);
  add('no-violation', 'No cloud publish while a modelled link was down', violations.length === 0, `${violations.length} violations`);
  const sc = meta.scenario as string;
  const pB = paths.find((p) => p.device === B);
  const pA = paths.find((p) => p.device === A);
  if (['relay-main', 'loss-20', 'loss-5', 'faults', 'no-relay', 'dense'].includes(sc)) {
    add('provisional', 'Truck firmware reached PROVISIONAL', !!toState('PROVISIONAL'), toState('PROVISIONAL') ? `t=${S(toState('PROVISIONAL').t)} s` : 'missing');
    add('hazard', 'Truck firmware confirmed HAZARD', !!toState('HAZARD'), toState('HAZARD') ? `t=${S(toState('HAZARD').t)} s` : 'missing');
    const fs0 = strobe.find((s) => s.name === 'FULL');
    add('strobe', 'Full strobe at night (local decision)', !!fs0, fs0 ? `t=${S(fs0.t)} s` : 'missing');
    const directToB = deliveries.filter((d) => d.from === T && d.to === B);
    add('range-honoured', 'Every truck->B delivery was within modelled range', directToB.every((d) => d.distAtTxM <= range), `${directToB.length} direct deliveries, max ${Math.max(0, ...directToB.map((d) => d.distAtTxM))} m`);
  }
  if (['relay-main', 'loss-20', 'loss-5', 'faults', 'dense'].includes(sc)) {
    add('geom-A', 'Car A ~1.2 km behind at first transmission', geometry.A ? Math.abs(geometry.A.routeGapM - 1200) <= 150 : false, geometry.A ? `${geometry.A.routeGapM} m route gap` : 'n/a');
    add('geom-B', 'Car B ~2.4 km behind at first transmission', geometry.B ? Math.abs(geometry.B.routeGapM - 2400) <= 150 : false, geometry.B ? `${geometry.B.routeGapM} m route gap` : 'n/a');
    add('B-via-relay', 'Car B first heard the hazard via a relay (hop >= 1)', !!pB?.received && pB.hop >= 1, pB?.received ? `hop ${pB.hop} via ${pB.hops?.map((h: any) => h.from).join(' -> ')}` : 'never received');
    add('B-outside-range', 'Car B was outside direct range at first receipt', !!pB?.outsideDirectRange, pB?.received ? `${pB.distToTruckM_truth} m (range ${range} m)` : 'n/a');
    add('B-alert', 'Car B receiver alerted its driver', !!pB?.alert, pB?.alert ? `t=${pB.alert.s} s at ${pB.alert.forwardDistM} m` : 'none');
    const before = firstCloud && uploads[0] ? cloud.filter((e) => e.w < (cloud.find((c) => c.tp.startsWith('v1/mule/'))?.w ?? Infinity)) : [];
    add('quiet-cloud', 'Nothing reached the cloud before the first paired-phone upload', before.length === 0, `${before.length} earlier cloud messages`);
    if (sc === 'relay-main') {
      add('A-upload', 'Car A\'s paired phone uploaded the queued incident', uploads.some((u) => u.device === A), uploads.map((u) => `${u.device}@${u.s}s`).join(', ') || 'none');
      add('patrol-once', 'Patrol shows the incident exactly once', patrol.queried ? patrol.forEvent === 1 : null, patrol.queried ? `${patrol.forEvent} incident(s) for ${firstTx?.eventId}` : `not checked (${patrol.error ?? 'skipped'})`);
      add('clearance', 'Clearance broadcast after the truck left', !!clearTx, clearTx ? `t=${S(clearTx.t)} s` : 'none');
    }
  }
  if (sc === 'no-relay') {
    add('B-no-early', 'Car B received nothing while outside direct range', !pB?.received || pB.outsideDirectRange === false, pB?.received ? `first receipt at ${pB.distToTruckM_truth} m, hop ${pB.hop}` : 'no receipt at all');
    add('B-direct-only', 'Car B\'s first receipt (if any) was direct', !pB?.received || pB.hop === 0, pB?.received ? `hop ${pB.hop}` : 'no receipt');
    add('no-cloud', 'No cloud message while all links down', cloud.length === 0, `${cloud.length} cloud messages`);
  }
  if (sc === 'opposite') {
    const alerts = receivers.flatMap((r) => obsOf(r, 'alert-start'));
    add('no-alert', 'No driver alert on the opposite carriageway', alerts.length === 0, `${alerts.length} alerts`);
    const inel = receivers.flatMap((r) => obsOf(r, 'alert-ineligible')).filter((x) => /different carriageway/.test(x.reason));
    add('reasoned', 'Receivers logged "different carriageway"', inel.length > 0, `${inel.length} decisions`);
  }
  if (sc === 'safe-stop') {
    add('safe-state', 'Truck classified SAFE_STOP', !!toState('SAFE_STOP'), toState('SAFE_STOP') ? `t=${S(toState('SAFE_STOP').t)} s` : 'missing');
    add('no-tx', 'No hazard broadcast', txs.length === 0, `${txs.length} broadcasts`);
    const safeMsgs = truckStatus.filter((m) => m.state === 'SAFE_STOP');
    add('one-event', 'Exactly one safe-stop cloud event', safeMsgs.length === 1, `${safeMsgs.length}`);
    add('no-strobe', 'Strobe stayed off', !strobe.some((s) => s.name !== 'OFF'), strobe.map((s) => s.name).join(',') || 'never changed');
    if (patrol.queried) {
      const inc = patrol.incidents as any[];
      add('server-safe', 'Server stored it as SAFE_STOP with no patrol alert', inc.length === 1 && inc[0].classification === 'SAFE_STOP' && patrol.alerts.length === 0,
        `${inc.map((i) => i.classification).join(',') || 'no incidents'}; ${patrol.alerts.length} alerts`);
    } else add('server-safe', 'Server stored it as SAFE_STOP with no patrol alert', null, `not checked (${patrol.error})`);
  }
  if (sc === 'jam') {
    for (const id of ['TRUCK-01', 'TRUCK-02', 'TRUCK-04']) {
      const q = obsOf(id, 'state').find((s) => s.to === 'QUEUE');
      add(`queue-${id}`, `${id} classified QUEUE (ordinary queue)`, !!q, q ? `t=${S(q.t)} s` : (obsOf(id, 'state').map((s) => s.to).join(',') || 'none'));
    }
    const h3 = obsOf('TRUCK-03', 'state').find((s) => s.to === 'HAZARD' && s.manual);
    add('breakdown', 'TRUCK-03 manual breakdown -> HAZARD inside the queue', !!h3, h3 ? `t=${S(h3.t)} s` : 'missing');
    const stays = obsOf('TRUCK-03', 'state').filter((s) => s.to === 'CLEARED').length === 0;
    add('breakdown-persists', 'TRUCK-03 hazard persists after the queue dissolves', stays, stays ? 'no clearance' : 'cleared');
    if (patrol.queried) {
      const inc = patrol.incidents as any[];
      const t3 = inc.find((i) => i.vehicleId === 'TRUCK-03');
      const others = inc.filter((i) => i.vehicleId !== 'TRUCK-03');
      add('server-jam', 'Server: queue trucks JAM (or cleared), TRUCK-03 HAZARD with jam flag and manual evidence',
        !!t3 && t3.classification === 'HAZARD' && t3.manual && t3.jam && others.every((o) => ['JAM', 'CLEARED'].includes(o.classification)),
        `TRUCK-03 ${t3 ? `${t3.classification} manual=${t3.manual} jam=${t3.jam}` : 'missing'}; others ${others.map((o) => `${o.vehicleId}:${o.classification}`).join(', ')}`);
    }
    const rxAttempts = radioStats.delivered + radioStats.collisions;
    add('collisions-bounded', 'Jitter + reduced QUEUE rate keep collisions under 10 % of receptions', radioStats.collisions <= rxAttempts * 0.10, `${radioStats.collisions} collisions / ${rxAttempts} receptions (${((100 * radioStats.collisions) / Math.max(1, rxAttempts)).toFixed(1)} %)`);
  }
  if (sc === 'faults') {
    const v = verdicts[B ?? ''] ?? {};
    const all = Object.values(verdicts).reduce((acc, x) => { for (const k in x) acc[k] = (acc[k] ?? 0) + x[k]; return acc; }, {} as Record<string, number>);
    add('dupes', 'Duplicates suppressed', (all.duplicate ?? 0) > 0, `${all.duplicate ?? 0} duplicate verdicts`);
    add('ordering', 'Older revision delivered after newer is ignored (out-of-order)', (all['stale-revision'] ?? 0) > 0, `stale-revision ${all['stale-revision'] ?? 0}`);
    add('expiry', 'Packet held past its 30 s lifetime is dropped as expired', (all.expired ?? 0) > 0, `expired ${all.expired ?? 0}`);
    add('crc', 'Corrupted frames rejected by CRC', (all.crc ?? 0) > 0 || radioStats.faults === 0, `${all.crc ?? 0} crc verdicts`);
    const starts = obsOf(B, 'alert-start').length;
    add('single-alert', 'Car B alerted once per event', starts === 1, `${starts} alert starts`);
    void v;
  }
  if (sc === 'dense') {
    const starts = receivers.map((r) => ({ r, n: obsOf(r, 'alert-start').length }));
    add('alert-once', 'Every receiver alerted at most once', starts.every((x) => x.n <= 1), starts.map((x) => `${x.r}:${x.n}`).join(' '));
    const cancels = receivers.reduce((a, r) => a + obsOf(r, 'relay-cancel').length, 0);
    add('cancel', 'Redundant forwards were cancelled', cancels > 0, `${cancels} cancellations`);
    const maxHop = Math.max(0, ...deliveries.map((d) => d.hop ?? 0));
    add('hop-limit', 'No frame exceeded hop 3', maxHop <= 3, `max hop ${maxHop}`);
    const relays = receivers.reduce((a, r) => a + obsOf(r, 'relay-tx').length, 0);
    add('airtime', 'Relay airtime bounded (relays <= 4x originator broadcasts)', relays <= 4 * txs.length, `${relays} relays for ${txs.length} originator frames`);
  }
  if (sc === 'loss-20' || sc === 'loss-5') {
    add('drops-logged', 'Packet drops recorded', radioStats.dropped > 0, `${radioStats.dropped} drops`);
  }
  const decided = checks.filter((c) => c.pass !== null);
  const verdict = decided.every((c) => c.pass) ? 'PASS' : 'FAIL';
  timeline.sort((a, b) => a.s - b.s);
  const summary = {
    runId: meta.runId, scenario: sc, title: meta.title, seed: meta.seed, epochMs: epoch, generatedAt: new Date().toISOString(),
    devices: meta.devices, traffic: meta.traffic, radio: meta.radio, geometry, packetPaths: paths, radioStats, verdicts, relayStats,
    latencyMs: Object.fromEntries(Object.entries(latencies).map(([k, a]) => [k, { n: a.length, median: pct(a, 0.5), p95: pct(a, 0.95) }])),
    warnings, uploads, cloudMessages: cloud.length, truckStatusMessages: truckStatus.length, patrol, clearance, violations: violations.length,
    timeline, checks, verdict,
  };
  fs.writeFileSync(path.join(runDir, 'summary.json'), JSON.stringify(summary, null, 2));
  return summary;
}

// CLI: tsx src/analyzer.ts <runDir|runId> [--server]
if (process.argv[1] && process.argv[1].endsWith('analyzer.ts')) {
  // default: offline (re-uses the server snapshot stored at the end of the run); --server queries the live server
  const arg = process.argv.slice(2).find((a) => !a.startsWith('--'));
  const dir = arg && fs.existsSync(arg) ? arg : path.join(CFG.runsDir, arg ?? '');
  analyze(dir, { queryServer: process.argv.includes('--server') }).then((s) => {
    console.log(`${s.runId}: ${s.verdict}`);
    for (const c of s.checks) console.log(`  ${c.pass === null ? 'SKIP' : c.pass ? 'PASS' : 'FAIL'}  ${c.desc}  — ${c.detail}`);
  });
}
