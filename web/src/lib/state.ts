// Pure reducer from recorded/live bus events to a view state. Shared by the live MQTT feed and the
// replay feed so a replay is rendered by exactly the same code as the live run.
// Everything here is OBSERVER instrumentation (sim/*, obs/*, io/*, bridge/*, v1/*). The patrol
// presentation never uses this module: it talks only to the Spring server.

export interface Ev { tp: string; t: number; p: any }

export interface TruthVehicle {
  id: string; k: string; e?: boolean; r?: 'truck' | 'receiver'; cw: 'NB' | 'SB'; ch: number; nb?: number;
  lon: number; lat: number; h: number; v: number; a?: number; b: boolean; lo?: number; w?: number; s?: number;
  L: number; W?: number; bg: boolean; why?: string; lb?: string;
}
export interface TruthFrame { t: number; s: number; night: boolean; full: boolean; vehicles: TruthVehicle[]; cell: Record<string, number>; strobe: Record<string, number> }

export interface DeviceMeta { id: string; role: 'truck' | 'receiver'; backend: string; label: string; hello: boolean; stale: boolean; fw?: string; fallbackChosen?: boolean }
export interface RunMeta {
  runId: string; scenario: string; title: string; purpose: string; expect: string[]; seed: number; status: string; speed: number;
  epochMs: number; t: number; elapsedS: number; durationS: number; night: boolean;
  radio: { rangeM: number; lossPct: number; latencyMs: [number, number]; model: string; faults?: unknown };
  cellZones: { fromNbM: number; toNbM: number; state: string; label: string }[];
  focus: { truckId: string; relayId?: string; targetId?: string };
  traffic: {
    factor: number; source: string; provider?: string; detail: string; fetchedAt?: string;
    cacheAgeS?: number; cacheTtlS?: number; currentSpeed?: number; freeFlowSpeed?: number; confidence?: number; point?: string;
  };
  devices: DeviceMeta[];
  /** false in live Wokwi mode: the engine refuses to replace a live board with local firmware */
  fallbackAllowed?: boolean;
}

export interface RadioTx { txId: string; from: string; t: number; eventId: string; state: string; revision: number; seq: number; hop: number; airtimeMs: number; rangeM: number; lat: number; lon: number }
export interface RadioDeliver { txId: string; from: string; to: string; txT: number; rxT: number; t: number; distAtTxM: number; distAtRxM: number; latencyMs: number; fault: string | null; hop: number; state: string; eventId: string }
export interface RadioMiss { kind: 'out-of-range' | 'drop' | 'collision'; txId: string; from: string; to: string; t: number; distM?: number; reason?: string }

export interface BridgeMsg {
  type: 'alert' | 'update' | 'end' | 'expired' | 'clear' | 'status' | 'upload'; receiverId: string; eventId?: string; state?: string;
  revision?: number; distM?: number; level?: number; hop?: number; via?: string; lat?: number; lon?: number; detectedAtMs?: number;
  lastBroadcastMs?: number; tMs: number; speedKmh?: number; why?: string; manual?: boolean; dark?: boolean; uplink?: boolean;
  events?: number; alerting?: boolean; rx?: number; relayed?: number; fw?: string; uploaded?: number; reason?: string; heldMs?: number; t: number;
}

export interface DeviceView {
  display?: string[]; led?: [number, number, number]; strobe: number; strobeSince: number; beeps: { t: number; ms: number; hz: number }[];
  state?: string; stateSince?: number; eventId?: string; revision?: number; cell?: number; uplink?: boolean;
}

export interface LogEntry { t: number; who: string; kind: string; text: string; tone: 'info' | 'radio' | 'warn' | 'alert' | 'cloud' | 'drop' | 'ok' }

export interface SimView {
  run?: RunMeta;
  t: number;
  devices: Record<string, DeviceView>;
  bridge: Record<string, { status?: BridgeMsg; active?: BridgeMsg; last?: BridgeMsg; history: BridgeMsg[] }>;
  tx: RadioTx[];
  deliver: RadioDeliver[];
  miss: RadioMiss[];
  firstReceipt: Record<string, { t: number; hop: number; distM: number; via: string }>;
  cloud: { tp: string; t: number; p: any }[];
  log: LogEntry[];
  cell: Record<string, number>;
}

export function emptyView(): SimView {
  return { t: 0, devices: {}, bridge: {}, tx: [], deliver: [], miss: [], firstReceipt: {}, cloud: [], log: [], cell: {} };
}

const dev = (v: SimView, id: string): DeviceView => (v.devices[id] ??= { strobe: 0, strobeSince: 0, beeps: [] });
const STROBE = ['OFF', 'CAUTION', 'LOW', 'FULL'];
const km = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${Math.round(m)} m`);

/** Apply one event (mutates and returns the view). */
export function reduce(v: SimView, e: Ev): SimView {
  const { tp, p } = e;
  if (e.t > v.t) v.t = e.t;
  const parts = tp.split('/');
  const log = (who: string, kind: string, text: string, tone: LogEntry['tone']) => v.log.push({ t: e.t, who, kind, text, tone });

  if (tp === 'sim/run') { v.run = p; return v; }
  if (tp === 'sim/truth') { v.cell = p.cell ?? v.cell; return v; }
  if (parts[0] === 'io') {
    const d = dev(v, parts[1]);
    if (p.display) d.display = p.display;
    if (p.led) d.led = p.led;
    if (typeof p.strobe === 'number' && p.strobe !== d.strobe) { d.strobe = p.strobe; d.strobeSince = e.t; }
    if (p.beep) { d.beeps.push({ t: e.t, ms: p.beep.ms, hz: p.beep.hz }); if (d.beeps.length > 40) d.beeps.shift(); }
    return v;
  }
  if (parts[0] === 'bridge') {
    const id = parts[1];
    const b = (v.bridge[id] ??= { history: [] });
    if (p.type === 'status') { b.status = p; return v; }
    b.last = p;
    if (p.type === 'alert' || p.type === 'update') b.active = p;
    if (p.type === 'end' || p.type === 'expired' || p.type === 'clear') b.active = undefined;
    b.history.push(p);
    return v;
  }
  if (parts[0] === 'v1') {
    v.cloud.push({ tp, t: e.t, p });
    if (parts[1] === 'mule') log(parts[2], 'cloud', `uploads queued report: ${p.eventId} ${p.state} rev ${p.revision} via ${p.via}`, 'cloud');
    else if (parts[1] === 'trucks' && parts[3] === 'status') log(parts[2], 'cloud', `cloud status ${p.state}${p.queued ? ' (queued)' : ''}`, 'cloud');
    else if (parts[1] === 'sms') log(parts[2], 'cloud', 'SMS fallback report', 'cloud');
    return v;
  }
  if (parts[0] === 'obs' && parts[1] === 'radio') {
    const k = parts[2];
    if (k === 'tx') { v.tx.push({ ...p, t: p.txT ?? e.t }); log(p.from, 'radio-tx', `${p.hop ? 'relay' : 'broadcast'} ${p.state} rev ${p.revision} · hop ${p.hop} · ${p.airtimeMs} ms air`, 'radio'); }
    else if (k === 'deliver') v.deliver.push({ ...p, t: p.rxT ?? e.t });
    else if (k === 'out-of-range' || k === 'drop' || k === 'collision') {
      v.miss.push({ kind: k, txId: p.txId, from: p.from, to: p.to, t: e.t, distM: p.distAtTxM ?? p.distM, reason: p.reason });
      if (k !== 'out-of-range') log(p.to ?? '?', k, `${k} of ${p.txId}${p.reason ? ` (${p.reason})` : ''}`, 'drop');
    }
    return v;
  }
  if (parts[0] === 'obs' && parts[1] === 'engine') {
    if (parts[2] === 'cell') log(p.device, 'cell', `cellular ${['DOWN', 'SMS only', 'DATA'][p.state]} (${p.by})`, p.state === 2 ? 'ok' : 'info');
    if (parts[2] === 'button') log(p.device, 'button', `driver hazard button (${p.by})`, 'warn');
    if (parts[2] === 'device-stale') log(p.device, 'stale', `device STALE: no tick ack (${p.backend})`, 'warn');
    if (parts[2] === 'reset') v.log.length = 0;
    return v;
  }
  if (parts[0] === 'obs') {
    const id = parts[1], k = parts[2];
    const d = dev(v, id);
    switch (k) {
      case 'state':
        d.state = p.to; d.stateSince = e.t; d.eventId = p.eventId; d.revision = p.revision;
        log(id, 'state', `${p.from} → ${p.to} · ${p.reason}`, p.to === 'HAZARD' || p.to === 'PROVISIONAL' ? 'alert' : p.to === 'CLEARED' || p.to === 'MOVING' ? 'ok' : 'info');
        break;
      case 'strobe': log(id, 'strobe', `strobe ${STROBE[p.mode] ?? p.mode}`, 'warn'); break;
      case 'radio-rx': {
        if (p.verdict?.startsWith('accepted') && !v.firstReceipt[id]) v.firstReceipt[id] = { t: e.t, hop: p.hop, distM: p.distToHazardM, via: p.detail };
        if (p.verdict !== 'duplicate') log(id, 'rx', `hears ${p.state} rev ${p.revision} hop ${p.hop} · ${p.verdict}${p.distToHazardM ? ` · ${km(p.distToHazardM)} to truck` : ''}`, p.verdict?.startsWith('accepted') ? 'radio' : 'drop');
        break;
      }
      case 'alert-start': log(id, 'alert', `DRIVER WARNING · ${p.state} ${km(p.forwardDistM)} ahead (hop ${p.hop})`, 'alert'); break;
      case 'alert-end': log(id, 'alert-end', `warning ends · ${p.reason ?? ''}`, 'ok'); break;
      case 'alert-ineligible': if (!v.log.some((l) => l.who === id && l.kind === 'inelig' && e.t - l.t < 20000)) log(id, 'inelig', `heard, no warning · ${p.reason ?? p.why}`, 'info'); break;
      case 'relay-scheduled': break;
      case 'relay-tx': break;
      case 'relay-cancel': log(id, 'relay-cancel', `relay cancelled · covered by a better-placed forwarder (${km(p.theirUpstreamM ?? 0)} vs ${km(p.myUpstreamM ?? 0)} upstream)`, 'info'); break;
      case 'mule-upload': log(id, 'mule', `paired phone online · uploads ${p.eventId} rev ${p.revision} (held ${Math.round((p.heldMs ?? 0) / 1000)} s)`, 'cloud'); break;
      case 'uplink': d.uplink = !!p.uplink; log(id, 'uplink', `paired phone uplink ${p.uplink ? 'UP' : 'DOWN'}`, p.uplink ? 'ok' : 'info'); break;
      case 'cell': d.cell = p.state; break;
      case 'event-new': log(id, 'event', `new event ${p.eventId}`, 'info'); break;
      case 'cloud-flush': log(id, 'cloud', `flushes ${p.count} queued cloud message(s)`, 'cloud'); break;
      default: break;
    }
  }
  return v;
}

/** Strobe lamp intensity (0..1) for a mode at scenario time t (ms). Deterministic so capture is repeatable. */
export function strobeIntensity(mode: number, t: number): number {
  if (!mode) return 0;
  if (mode === 1) { const ph = (t % 1000) / 1000; return ph < 0.12 ? 1 : 0; }             // CAUTION: single 120 ms flash at 1 Hz
  const ph = (t % 700) / 700;                                                               // LOW/FULL: double flash
  const on = ph < 0.09 || (ph > 0.18 && ph < 0.27);
  return on ? (mode === 3 ? 1 : 0.55) : 0;
}
export const strobeName = (m: number) => STROBE[m] ?? String(m);
