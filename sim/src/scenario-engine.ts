// Scenario engine: ONE scenario clock for world physics, firmware inputs, radio latency and cameras.
// Lockstep: each 100 ms tick is acknowledged by every device and by the radio model before the next.
// Pause / speed / reset therefore apply uniformly to firmware timers, radio and rendering.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { MqttClient } from 'mqtt';
import { Route, type RouteJson } from '../../shared/route';
import { SCENARIOS, scenarioById, EPOCH_MS, type Scenario } from '../../shared/scenarios';
import { CFG } from './config';
import { connect, pubJson, log } from './bus';
import { World, type CellOverride } from './world';
import { Rng, hashSeed } from './rng';

type Backend = 'local-firmware' | 'wokwi-live';
interface Dev {
  id: string; role: 'truck' | 'receiver'; backend: Backend; expectedBackend: Backend; hello: boolean; fw?: string;
  helloAt?: number; lastAck: number; lastAckAt?: number; ackCount: number; stale: boolean; fallbackChosen?: boolean;
  /** live boards: last answered roundtrip probe (sim/ping -> sim/pong) and whether it was for THIS run */
  pongAt?: number; rttMs?: number; pongCount: number; roundtrip: boolean;
}
/** A live board is only "live" while it answers: a fresh ping/pong or tick ack within this window. */
const LIVE_FRESH_MS = 6000;
const PING_MS = 2000;
/** Live Wokwi boards are never silently replaced by native firmware; explicit opt-in only. */
const FALLBACK_ALLOWED = CFG.live.length === 0 || process.env.TS_ALLOW_FALLBACK === '1';

const route = new Route(JSON.parse(fs.readFileSync(CFG.routeJson, 'utf8')) as RouteJson);
const client: MqttClient = await connect('scenario-engine');
// Global "mute all sounds" (presenter control). Persisted so it survives resets and engine restarts;
// published retained on sim/mute so every page, the device host and Wokwi boards (via the bridge) obey it.
const MUTE_FILE = path.join(CFG.runsDir, '.mute.json');
let muted = (() => { try { return !!JSON.parse(fs.readFileSync(MUTE_FILE, 'utf8')).muted; } catch { return false; } })();
function publishMute() { client.publish('sim/mute', JSON.stringify({ muted, t: Date.now() }), { retain: true, qos: 1 }); }
publishMute();

let sc: Scenario = scenarioById(CFG.scenario) ?? SCENARIOS[0];
let seed = sc.seed;
let runId = '';
let world: World;
let gpsRng: Rng;
let t = 0;                    // ms since scenario start
let speed = CFG.speed;        // 0 => as fast as acks allow
let status: 'waiting-devices' | 'ready' | 'running' | 'paused' | 'finished' = 'waiting-devices';
let devices = new Map<string, Dev>();
let radioReady = false;
let radioAck = -1;
let strobe: Record<string, number> = {};
let cellOverride: CellOverride = {};
let lastCell: Record<string, number> = {};
let dayOverride: boolean | null = null;
let radioOverride: { lossPct?: number; rangeM?: number } = {};
let pendingButtons = new Set<string>();
let traffic: {
  factor: number; source: string; provider: string; detail: string; fetchedAt: string;
  cacheAgeS?: number; cacheTtlS?: number; currentSpeed?: number; freeFlowSpeed?: number; confidence?: number; point?: string;
} = {
  factor: 1, source: 'offline-seeded', provider: 'offline-seeded',
  detail: 'Synthetic seeded night mix (not measured)', fetchedAt: '',
};
let autoplay = CFG.autoplay;
const fallbacks = new Set<string>();

function stamp() {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function obs(kind: string, payload: Record<string, unknown>) {
  pubJson(client, `obs/engine/${kind}`, { ...payload, t: EPOCH_MS + t });
}

function runMeta() {
  return {
    runId, scenario: sc.id, title: sc.title, purpose: sc.purpose, expect: sc.expect, seed, status, speed, muted,
    epochMs: EPOCH_MS, t: EPOCH_MS + t, elapsedS: t / 1000, durationS: sc.durationS,
    night: dayOverride === null ? sc.night : !dayOverride,
    radio: { ...sc.radio, ...radioOverride, model: 'SIMULATED range-limited delivery (not RF)' },
    cellZones: sc.cellZones, focus: sc.focus,
    traffic,
    devices: [...devices.values()].map((d) => ({
      id: d.id, role: d.role, backend: d.backend, expectedBackend: d.expectedBackend, hello: d.hello, fw: d.fw,
      helloAt: d.helloAt, lastAck: d.lastAck, lastAckAt: d.lastAckAt, ackCount: d.ackCount,
      stale: d.stale, fallbackChosen: !!d.fallbackChosen,
      pongAt: d.pongAt, rttMs: d.rttMs, pongCount: d.pongCount, roundtrip: d.roundtrip, fresh: isFresh(d),
      label: d.backend === 'wokwi-live' ? (d.hello ? 'LIVE WOKWI' : 'WOKWI EXPECTED · not connected') : d.fallbackChosen ? 'LOCAL FIRMWARE (operator fallback)' : 'LOCAL FIRMWARE (native build of shared core)',
    })),
    cellOverride, dayOverride, fallbackAllowed: FALLBACK_ALLOWED,
  };
}

function isFresh(d: Dev, now = Date.now()): boolean {
  if (d.backend !== 'wokwi-live') return d.hello && !d.stale;
  const last = Math.max(d.pongAt ?? 0, d.lastAckAt ?? 0);
  return d.hello && d.roundtrip && now - last <= LIVE_FRESH_MS;
}

function publishRun() { pubJson(client, 'sim/run', runMeta(), { retain: true }); }

async function fetchTraffic() {
  try {
    const r = await fetch(`${CFG.serverUrl}/api/traffic/flow`, { signal: AbortSignal.timeout(2500) });
    if (r.ok) {
      const j = (await r.json()) as any;
      if (j.available && j.currentSpeed && j.freeFlowSpeed) {
        traffic = {
          factor: Math.max(0.3, Math.min(1.2, j.currentSpeed / j.freeFlowSpeed)),
          source: 'tomtom-live',
          provider: j.provider ?? 'TomTom Traffic Flow API (Flow Segment Data)',
          detail: `TomTom flow ${j.currentSpeed}/${j.freeFlowSpeed} km/h (factor ${(j.currentSpeed / j.freeFlowSpeed).toFixed(2)}), conf ${j.confidence}`,
          fetchedAt: j.fetchedAt ?? '',
          cacheAgeS: typeof j.cacheAgeS === 'number' ? j.cacheAgeS : 0,
          cacheTtlS: typeof j.cacheTtlS === 'number' ? j.cacheTtlS : 300,
          currentSpeed: Number(j.currentSpeed),
          freeFlowSpeed: Number(j.freeFlowSpeed),
          confidence: Number(j.confidence),
          point: j.point,
        };
        return;
      }
    }
  } catch { /* server or key unavailable */ }
  traffic = {
    factor: 1, source: 'offline-seeded', provider: 'offline-seeded',
    detail: 'Synthetic seeded night mix (not measured); TomTom unavailable', fetchedAt: '',
  };
}

async function reset(scId?: string, newSeed?: number) {
  if (scId) sc = scenarioById(scId) ?? sc;
  seed = newSeed ?? (scId ? sc.seed : seed);
  status = 'waiting-devices';
  t = 0;
  strobe = {}; lastCell = {}; pendingButtons = new Set(); radioAck = -1; radioReady = false;
  if (scId) { cellOverride = {}; dayOverride = null; radioOverride = {}; }
  await fetchTraffic();
  // reset the cloud server's demo state (incidents, alerts, dedupe caches) between runs
  try { await fetch(`${CFG.serverUrl}/api/admin/reset`, { method: 'POST', signal: AbortSignal.timeout(2000) }); } catch { /* server optional */ }
  world = new World(route, sc, seed, traffic);
  gpsRng = new Rng(hashSeed('gps', sc.id, seed));
  runId = `${sc.id}-s${seed}-${stamp()}`;
  devices = new Map();
  for (const v of sc.vehicles) {
    if (!v.device) continue;
    const live = CFG.live.includes(v.device.id) && !fallbacks.has(v.device.id);
    const backend: Backend = live ? 'wokwi-live' : 'local-firmware';
    devices.set(v.device.id, {
      id: v.device.id, role: v.device.role, backend, expectedBackend: CFG.live.includes(v.device.id) ? 'wokwi-live' : 'local-firmware',
      hello: false, lastAck: -1, ackCount: 0, stale: false, fallbackChosen: fallbacks.has(v.device.id),
      pongCount: 0, roundtrip: false,
    });
  }
  abortWait?.();
  // Publish sim/reset BEFORE sim/run so live browser feeds clear old state first and keep the new retained sim/run.
  pubJson(client, 'sim/reset', { runId, scenario: sc.id, seed, devices: [...devices.values()].map((d) => ({ id: d.id, role: d.role, backend: d.backend })) });
  publishRun();
  obs('reset', { runId, scenario: sc.id, seed, traffic: traffic.source });
  log('engine', `reset -> ${runId} (${[...devices.values()].map((d) => `${d.id}:${d.backend}`).join(', ')}) traffic=${traffic.source}`);
  publishTruth();
}

function allReady() {
  // live boards must also have answered a roundtrip for THIS run: a hello alone never makes a run ready
  return radioReady && [...devices.values()].every((d) => d.hello && (d.backend !== 'wokwi-live' || d.roundtrip));
}
function maybeReady() {
  if (status === 'waiting-devices' && allReady()) {
    status = autoplay ? 'running' : 'ready';
    obs('ready', { runId });
    publishRun();
    if (status === 'running') loop();
    return true;
  }
  return false;
}

// Roundtrip probe for live boards, in every state (waiting, ready, paused, running).
let pingN = 0;
const pingSent = new Map<number, number>();
setInterval(() => {
  const now = Date.now();
  pingN++;
  pingSent.set(pingN, now);
  for (const n of pingSent.keys()) if (n < pingN - 30) pingSent.delete(n);
  for (const d of devices.values()) {
    if (d.backend !== 'wokwi-live') continue;
    client.publish(`sim/ping/${d.id}`, JSON.stringify({ n: pingN }));
    const last = Math.max(d.pongAt ?? 0, d.lastAckAt ?? 0, d.helloAt ?? 0);
    if (d.hello && !d.stale && last > 0 && now - last > CFG.ackTimeoutMs) {
      d.stale = true;
      obs('device-stale', { device: d.id, backend: d.backend, silentMs: now - last });
      log('engine', `device ${d.id} stale (no roundtrip for ${now - last} ms) - marked STALE, run held, not replaced`);
      publishRun();
    }
  }
}, PING_MS).unref();

client.subscribe(['sim/hello/+', 'sim/ack/+', 'sim/pong/+', 'bridge/+', 'io/+']);
client.on('message', (topic, buf) => {
  let m: any;
  try { m = JSON.parse(buf.toString()); } catch { return; }
  const [a, b, id] = topic.split('/');
  if (a === 'sim' && b === 'hello') {
    let changed = false;
    if (id === 'radio') {
      if (m.runId === runId && !radioReady) { radioReady = true; changed = true; }
    } else {
      const d = devices.get(id);
      if (d && (m.runId === runId || m.backend === 'wokwi-live')) {
        if (m.backend !== d.backend) {
          obs('backend-mismatch', { device: id, expected: d.backend, got: m.backend });
          log('engine', `ignoring ${m.backend} hello for ${id}: run expects ${d.backend}`);
          return;
        }
        const wasHello = d.hello;
        const wasStale = d.stale;
        d.hello = true; d.fw = m.fw; d.stale = false; d.helloAt = Date.now();
        if (!wasHello || wasStale) {
          changed = true;
          log('engine', `hello ${id} (${m.backend}, ${m.fw})`);
        }
      }
    }
    if (!maybeReady() && changed) publishRun();
  } else if (a === 'sim' && b === 'pong') {
    const d = devices.get(id);
    if (!d || d.backend !== 'wokwi-live') return;
    const sent = pingSent.get(Number(m.n));
    d.pongAt = Date.now(); d.pongCount++;
    if (sent) d.rttMs = d.pongAt - sent;
    const first = !d.roundtrip && m.runId === runId && d.hello;
    if (first) { d.roundtrip = true; obs('device-roundtrip', { device: id, rttMs: d.rttMs ?? null }); log('engine', `roundtrip ${id} ok (${d.rttMs ?? '?'} ms) for ${runId}`); }
    if (d.stale) { d.stale = false; obs('device-recovered', { device: id }); log('engine', `device ${id} recovered`); publishRun(); }
    if (first && !maybeReady()) publishRun();
  } else if (a === 'sim' && b === 'ack') {
    if (id === 'radio') radioAck = Math.max(radioAck, Number(m.t));
    else { const d = devices.get(id); if (d) { d.lastAck = Math.max(d.lastAck, Number(m.t)); d.lastAckAt = Date.now(); d.ackCount++; if (d.stale) { d.stale = false; obs('device-recovered', { device: id }); log('engine', `device ${id} recovered`); publishRun(); } } }
    ackWaiter?.();
  } else if (a === 'bridge') {
    world?.onAlert(b, m);
  } else if (a === 'io') {
    if (typeof m.strobe === 'number') strobe[b] = m.strobe;
  }
});

let ackWaiter: (() => void) | null = null;
let abortWait: (() => void) | null = null;
/**
 * Lockstep wait for one tick. Local firmware that misses the timeout is marked STALE and skipped (as before).
 * Live Wokwi boards are NEVER skipped: the scenario clock is held until the real firmware acks this tick, and
 * the tick input is re-sent every 2 s (the firmware re-acks duplicates without re-running them), so a board
 * that reconnects mid-run resumes exactly where it was. Reset aborts the wait.
 */
function waitAcks(tAbs: number, inputs: Map<string, Record<string, unknown>>): Promise<string[]> {
  return new Promise((resolve) => {
    const start = Date.now();
    const pending = (d: Dev) => d.lastAck < tAbs && (d.backend === 'wokwi-live' || !d.stale);
    let timedOut = false;
    const done = (r: string[]) => { ackWaiter = null; abortWait = null; clearTimeout(timer); clearInterval(resend); resolve(r); };
    const check = () => {
      const missing = [...devices.values()].filter(pending).map((d) => d.id);
      if (radioAck < tAbs) missing.push('radio');
      if (missing.length === 0) { done([]); return true; }
      if (timedOut && missing.every((id) => devices.get(id)?.backend !== 'wokwi-live')) { done(missing); return true; }
      return false;
    };
    const timer = setTimeout(() => {
      timedOut = true;
      const missing = [...devices.values()].filter(pending).map((d) => d.id);
      for (const id of missing) {
        const d = devices.get(id)!;
        if (!d.stale) {
          d.stale = true;
          obs('device-stale', { device: id, backend: d.backend });
          log('engine', `device ${id} stale (no ack for ${CFG.ackTimeoutMs} ms) - ${d.backend === 'wokwi-live' ? 'run held until the live board acks' : 'marked STALE, not replaced'}`);
          publishRun();
        }
      }
      check();
    }, CFG.ackTimeoutMs);
    const resend = setInterval(() => {
      for (const d of devices.values()) {
        if (d.backend === 'wokwi-live' && d.lastAck < tAbs && inputs.has(d.id)) pubJson(client, `sim/dev/${d.id}/in`, inputs.get(d.id)!);
      }
    }, 2000);
    abortWait = () => done(['aborted']);
    if (!check()) ackWaiter = () => { check(); };
    void start;
  });
}

function cellFor(id: string): number {
  const o = cellOverride[id];
  if (o && o !== 'auto') return o === 'down' ? 0 : o === 'sms' ? 1 : 2;
  const v = world.vehicle(id);
  if (!v) return 2;
  const nb = world.nbChainage(v);
  for (const z of sc.cellZones) if (nb >= z.fromNbM && nb <= z.toNbM) return z.state === 'down' ? 0 : 1;
  return 2;
}

function publishTruth() {
  const night = dayOverride === null ? sc.night : !dayOverride;
  const vs = world.vehicles.map((v) => {
    const { p, heading } = world.position(v);
    if (v.bg) {
      // background traffic: compact record (2D silhouettes only)
      return { id: v.id, k: v.kind, cw: v.cw, ch: +v.ch.toFixed(1), lon: +p[0].toFixed(6), lat: +p[1].toFixed(6), h: +heading.toFixed(1), v: +(v.v * 3.6).toFixed(1), b: v.brake, L: v.length, bg: true };
    }
    return {
      id: v.id, k: v.kind, e: v.equipped, r: v.role, cw: v.cw, ch: +v.ch.toFixed(2), nb: +world.nbChainage(v).toFixed(1),
      lon: +p[0].toFixed(7), lat: +p[1].toFixed(7), h: +heading.toFixed(2), v: +(v.v * 3.6).toFixed(2), a: +v.a.toFixed(2),
      b: v.brake, lo: +v.lateral.toFixed(2), w: +v.wheelAngle.toFixed(2), s: +v.steer.toFixed(4), L: v.length, W: v.width,
      bg: v.bg, why: v.reason, lb: v.label,
    };
  });
  const cell: Record<string, number> = {};
  for (const d of devices.values()) cell[d.id] = cellFor(d.id);
  pubJson(client, 'sim/truth', { runId, t: EPOCH_MS + t, s: t / 1000, night, full: t % 500 === 0, vehicles: vs, cell, strobe });
}

let looping = false;
async function loop() {
  if (looping) return;
  looping = true;
  try {
    while (status === 'running') {
      const wall0 = Date.now();
      await tickOnce();
      if (t / 1000 >= sc.durationS) {
        status = 'finished';
        obs('finished', { runId });
        publishRun();
        log('engine', `finished ${runId}`);
        break;
      }
      const budget = speed > 0 ? CFG.tickMs / speed : 0;
      const wait = budget - (Date.now() - wall0);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    }
  } finally { looping = false; }
}

async function tickOnce() {
  const myRun = runId;
  t += CFG.tickMs;
  const dt = CFG.tickMs / 1000;
  world.step(dt, strobe);
  const tAbs = EPOCH_MS + t;
  const night = dayOverride === null ? sc.night : !dayOverride;
  const lux = night ? 2 : 800;
  const inputs = new Map<string, Record<string, unknown>>();
  for (const d of devices.values()) {
    const v = world.vehicle(d.id);
    if (!v) continue;
    const msg: Record<string, unknown> = { t: tAbs, cell: cellFor(d.id), lux };
    if (t % 1000 === 0) msg.gps = world.gps(v, gpsRng);
    if (v.pendingButton || pendingButtons.has(d.id)) { const by = v.pendingButton ? 'scenario' : 'operator'; msg.btn = true; v.pendingButton = false; pendingButtons.delete(d.id); obs('button', { device: d.id, by }); }
    if (lastCell[d.id] !== msg.cell) { obs('cell', { device: d.id, state: msg.cell, by: cellOverride[d.id] && cellOverride[d.id] !== 'auto' ? 'operator' : 'coverage-model' }); lastCell[d.id] = msg.cell as number; }
    inputs.set(d.id, msg);
    pubJson(client, `sim/dev/${d.id}/in`, msg);
  }
  pubJson(client, 'sim/clock', { runId, t: tAbs, s: t / 1000, speed, radio: { ...sc.radio, ...radioOverride } });
  publishTruth();
  await waitAcks(tAbs, inputs);
  if (myRun !== runId) return;
  if (t % 5000 === 0) publishRun();
}

// ------------------------------------------------------------------ HTTP control API ----
function body(req: http.IncomingMessage): Promise<any> {
  return new Promise((res) => {
    let s = '';
    req.on('data', (c) => (s += c));
    req.on('end', () => { try { res(s ? JSON.parse(s) : {}); } catch { res({}); } });
  });
}

const server = http.createServer(async (req, res) => {
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-headers', 'content-type');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
  const url = new URL(req.url ?? '/', 'http://x');
  const json = (code: number, o: unknown) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  try {
    if (url.pathname === '/api/health') return json(200, { ok: true, status, runId, t: EPOCH_MS + t });
    if (url.pathname === '/api/state') return json(200, runMeta());
    if (url.pathname === '/api/scenarios') return json(200, SCENARIOS.map((s) => ({ id: s.id, title: s.title, purpose: s.purpose, expect: s.expect, durationS: s.durationS })));
    if (url.pathname === '/api/control' && req.method === 'POST') {
      const b = await body(req);
      obs('operator', { action: b.action, value: b.value ?? null, scenario: b.scenario ?? null });
      switch (b.action) {
        case 'play':
          if (status === 'finished') break;
          if (status === 'paused' || status === 'ready') { status = 'running'; publishRun(); loop(); }
          else if (status === 'waiting-devices') autoplay = true;
          break;
        case 'pause': if (status === 'running') { status = 'paused'; publishRun(); } else autoplay = false; break;
        case 'step': if (status === 'paused' || status === 'ready') { status = 'paused'; await tickOnce(); publishRun(); } break;
        case 'speed': speed = Math.max(0, Number(b.value)); publishRun(); break;
        case 'mute':
          muted = !!b.muted;
          try { fs.mkdirSync(CFG.runsDir, { recursive: true }); fs.writeFileSync(MUTE_FILE, JSON.stringify({ muted })); } catch { /* best effort */ }
          publishMute(); publishRun();
          break;
        case 'reset': autoplay = b.autoplay ?? autoplay; await reset(b.scenario, b.seed !== undefined ? Number(b.seed) : undefined); break;
        case 'fallback':
          // explicit, labelled operator decision to replace a missing live board with local firmware.
          // Refused in live Wokwi mode unless TS_ALLOW_FALLBACK=1: live boards are never replaced.
          if (!FALLBACK_ALLOWED) {
            log('engine', `refused fallback for ${b.device ?? '?'}: live Wokwi mode (TS_LIVE) never substitutes native firmware`);
            return json(409, { error: 'fallback disabled in live Wokwi mode (set TS_ALLOW_FALLBACK=1 to allow)' });
          }
          if (b.device) { fallbacks.add(b.device); await reset(); }
          break;
        default: return json(400, { error: 'unknown action' });
      }
      return json(200, runMeta());
    }
    if (url.pathname === '/api/inject' && req.method === 'POST') {
      const b = await body(req);
      obs('operator', { inject: b.type, ...b });
      if (b.type === 'button') pendingButtons.add(b.device);
      else if (b.type === 'cell') cellOverride[b.device] = b.state;
      else if (b.type === 'daylight') dayOverride = b.value === null ? null : !!b.value;
      else if (b.type === 'radio') radioOverride = { ...radioOverride, ...(b.lossPct !== undefined ? { lossPct: Number(b.lossPct) } : {}), ...(b.rangeM ? { rangeM: Number(b.rangeM) } : {}) };
      else return json(400, { error: 'unknown inject' });
      publishRun();
      return json(200, runMeta());
    }
    if (url.pathname === '/api/runs') {
      const dirs = fs.existsSync(CFG.runsDir) ? fs.readdirSync(CFG.runsDir).filter((d) => fs.existsSync(path.join(CFG.runsDir, d, 'events.jsonl'))) : [];
      return json(200, dirs.sort().reverse().map((d) => {
        const sp = path.join(CFG.runsDir, d, 'summary.json');
        const s = fs.existsSync(sp) ? JSON.parse(fs.readFileSync(sp, 'utf8')) : null;
        return { runId: d, summary: s ? { verdict: s.verdict, scenario: s.scenario, checks: s.checks?.length } : null };
      }));
    }
    const m = url.pathname.match(/^\/api\/runs\/([\w.-]+)\/(summary|events)$/);
    if (m) {
      const f = path.join(CFG.runsDir, m[1], m[2] === 'summary' ? 'summary.json' : 'events.jsonl');
      if (!fs.existsSync(f)) return json(404, { error: 'not found' });
      res.writeHead(200, { 'content-type': m[2] === 'summary' ? 'application/json' : 'application/x-ndjson' });
      fs.createReadStream(f).pipe(res);
      return;
    }
    json(404, { error: 'not found' });
  } catch (e) {
    json(500, { error: String(e) });
  }
});
server.listen(CFG.enginePort, '127.0.0.1', () => log('engine', `control API http://127.0.0.1:${CFG.enginePort}`));

await reset(sc.id, seed);
process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));
