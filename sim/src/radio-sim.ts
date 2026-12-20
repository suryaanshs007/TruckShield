// Radio range simulator. Represents PHYSICS, not infrastructure: it never decides to send or relay.
// A frame published on radio/tx/{id} by firmware is delivered to radio/rx/{other} only if the other
// radio is within the modelled range at transmission time, survives the loss model and does not collide.
// Delivery time = LoRa time-on-air (SF9/125 kHz) + 50-200 ms jitter, on the scenario clock.
import type { MqttClient } from 'mqtt';
import { connect, pubJson, log } from './bus';
import { Rng, hashSeed } from './rng';
import { decodeHex, loraAirtimeMs } from '../../shared/packet';
import { haversine, type LngLat } from '../../shared/route';
import type { FaultSpec } from '../../shared/scenarios';

interface Pending {
  txId: string; from: string; to: string; hex: string; txT: number; rxT: number; distTx: number;
  fault?: string; airMs: number;
}

const client: MqttClient = await connect('radio-sim');
let runId = '';
let rng = new Rng(1);
let now = 0;
let epochMs = 0;
let cfg = { rangeM: 1500, lossPct: 0, latencyMs: [50, 200] as [number, number], faults: undefined as FaultSpec | undefined };
let radios = new Set<string>();
let pos = new Map<string, LngLat>();
let queue: Pending[] = [];
let txSeq = 0;
let delayedOnce = false;
// receiver busy windows for collision modelling: to -> list of [start, end, from, dist]
let busy = new Map<string, { s: number; e: number; from: string; d: number; txId: string }[]>();
const stats = { tx: 0, delivered: 0, outOfRange: 0, dropped: 0, collided: 0, duplicated: 0, reordered: 0, corrupted: 0, held: 0 };

function obs(kind: string, o: Record<string, unknown>) { pubJson(client, `obs/radio/${kind}`, { ...o, t: now }); }

client.subscribe(['sim/reset', 'sim/run', 'sim/truth', 'sim/clock', 'radio/tx/+']);
client.on('message', (topic, buf) => {
  if (topic.startsWith('radio/tx/')) return onTx(topic.slice(9), buf.toString().trim());
  let m: any;
  try { m = JSON.parse(buf.toString()); } catch { return; }
  if (topic === 'sim/reset' || (topic === 'sim/run' && m.runId && m.runId !== runId)) {
    runId = m.runId;
    rng = new Rng(hashSeed('radio', m.runId.replace(/-\d{8}-\d{6}$/, '')));
    queue = []; busy = new Map(); txSeq = 0; delayedOnce = false;
    radios = new Set((m.devices ?? []).map((d: any) => d.id));
    Object.keys(stats).forEach((k) => ((stats as any)[k] = 0));
    pubJson(client, 'sim/hello/radio', { runId, model: 'range-limited delivery, SF9 airtime, capture-aware collisions' });
    log('radio', `reset ${runId} radios=${[...radios].join(',')}`);
    if (topic === 'sim/run') { epochMs = m.epochMs; cfg = { rangeM: m.radio.rangeM, lossPct: m.radio.lossPct, latencyMs: m.radio.latencyMs, faults: m.radio.faults }; }
  } else if (topic === 'sim/run') {
    if (m.runId !== runId) return;
    epochMs = m.epochMs;
    cfg = { rangeM: m.radio.rangeM, lossPct: m.radio.lossPct, latencyMs: m.radio.latencyMs, faults: m.radio.faults };
    if (m.status === 'waiting-devices') pubJson(client, 'sim/hello/radio', { runId });
  } else if (topic === 'sim/truth') {
    if (m.runId !== runId) return;
    for (const v of m.vehicles) if (v.e) pos.set(v.id, [v.lon, v.lat]);
  } else if (topic === 'sim/clock') {
    if (m.runId !== runId) return;
    now = m.t;
    if (m.radio) cfg = { ...cfg, rangeM: m.radio.rangeM, lossPct: m.radio.lossPct, faults: m.radio.faults ?? cfg.faults };
    deliverDue();
    pubJson(client, 'sim/ack/radio', { t: now });
  }
});

function onTx(from: string, hex: string) {
  if (!runId) return;
  const p = decodeHex(hex);
  const txId = `${from}#${++txSeq}`;
  stats.tx++;
  const air = loraAirtimeMs(hex.length / 2);
  const src = pos.get(from);
  const summary = p ? { eventId: p.eventId, state: p.state, revision: p.revision, seq: p.seq, hop: p.hop } : { undecodable: true };
  obs('tx', { txId, from, ...summary, airtimeMs: +air.toFixed(1), rangeM: cfg.rangeM, txT: now, lat: src?.[1], lon: src?.[0] });
  if (!src) return;
  const f = cfg.faults ?? {};
  for (const to of radios) {
    if (to === from) continue;
    const dp = pos.get(to);
    if (!dp) continue;
    const d = haversine(src, dp);
    const base = { txId, from, to, distM: Math.round(d), ...summary };
    if (d > cfg.rangeM) { stats.outOfRange++; obs('out-of-range', base); continue; }
    if (rng.next() * 100 < cfg.lossPct) { stats.dropped++; obs('drop', { ...base, reason: `loss model ${cfg.lossPct}%` }); continue; }
    const jitter = rng.range(cfg.latencyMs[0], cfg.latencyMs[1]);
    let rxT = now + air + jitter;
    let fault: string | undefined;
    let out = hex;
    if (f.delayOnce && !delayedOnce && (now - epochMs) / 1000 >= f.delayOnce.afterS && p && p.state !== 'CLEARED') {
      delayedOnce = true; rxT += f.delayOnce.holdMs; fault = `held ${f.delayOnce.holdMs} ms (expiry test)`; stats.held++;
    } else if (f.lateProvisional && p && p.state === 'PROVISIONAL' && (now - epochMs) / 1000 >= f.lateProvisional.afterS) {
      rxT += f.lateProvisional.holdMs; fault = `late PROVISIONAL +${f.lateProvisional.holdMs} ms (out-of-order test)`; stats.reordered++;
    } else if (f.reorderPct && rng.next() * 100 < f.reorderPct) {
      rxT += f.reorderHoldMs ?? 4000; fault = `reordered +${f.reorderHoldMs ?? 4000} ms`; stats.reordered++;
    }
    if (f.corruptPct && rng.next() * 100 < f.corruptPct) {
      const i = 2 * rng.int(2, 45);
      out = hex.slice(0, i) + ((parseInt(hex.substr(i, 2), 16) ^ 0x20).toString(16).padStart(2, '0')) + hex.slice(i + 2);
      fault = (fault ? fault + ', ' : '') + 'bit flip'; stats.corrupted++;
    }
    queue.push({ txId, from, to, hex: out, txT: now, rxT, distTx: d, fault, airMs: air });
    if (f.duplicatePct && rng.next() * 100 < f.duplicatePct) {
      stats.duplicated++;
      queue.push({ txId: txId + 'd', from, to, hex, txT: now, rxT: rxT + rng.range(150, 900), distTx: d, fault: 'duplicate copy', airMs: air });
    }
  }
}

function deliverDue() {
  const due = queue.filter((q) => q.rxT <= now).sort((a, b) => a.rxT - b.rxT);
  if (!due.length) return;
  queue = queue.filter((q) => q.rxT > now);
  for (const q of due) {
    // collision: overlapping reception at the same receiver from a different sender, unless the
    // nearer one is >= 2x closer (~6 dB capture under free-space loss).
    const start = q.rxT - q.airMs;
    const list = (busy.get(q.to) ?? []).filter((b) => b.e > start - 2000);
    const clash = list.find((b) => b.from !== q.from && b.s < q.rxT && b.e > start);
    list.push({ s: start, e: q.rxT, from: q.from, d: q.distTx, txId: q.txId });
    busy.set(q.to, list);
    const dp = pos.get(q.to);
    const sp = pos.get(q.from);
    const distRx = dp && sp ? Math.round(haversine(sp, dp)) : null;
    const p = decodeHex(q.hex);
    const summary = p ? { eventId: p.eventId, state: p.state, revision: p.revision, seq: p.seq, hop: p.hop } : {};
    if (clash && !(q.distTx * 2 <= clash.d)) {
      stats.collided++;
      obs('collision', { txId: q.txId, from: q.from, to: q.to, with: clash.txId, distM: Math.round(q.distTx), ...summary });
      continue;
    }
    client.publish(`radio/rx/${q.to}`, q.hex);
    stats.delivered++;
    obs('deliver', {
      txId: q.txId, from: q.from, to: q.to, distAtTxM: Math.round(q.distTx), distAtRxM: distRx, txT: q.txT, rxT: q.rxT,
      latencyMs: Math.round(q.rxT - q.txT), airtimeMs: +q.airMs.toFixed(1), fault: q.fault ?? null, ...summary, stats,
    });
  }
}

process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));
log('radio', 'radio range simulator up (SIMULATED radio; MQTT transport)');
