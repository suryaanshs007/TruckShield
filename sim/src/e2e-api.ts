// API end-to-end test against the running local stack (broker + Spring server):
//   ingest -> incident, duplicate suppression, stale revision, patrol alert + acknowledgement (and
//   double-ack conflict), isolation (observer/radio/truth topics never reach the server), and with
//   --downtime: server stopped, QoS1 report published, server restarted -> persistent session redelivers.
import mqtt from 'mqtt';
import { execSync, spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { CFG, ROOT } from './config';

const S = CFG.serverUrl;
let pass = 0, fail = 0;
const ok = (c: boolean, msg: string) => { if (c) { pass++; console.log(`  PASS  ${msg}`); } else { fail++; console.log(`  FAIL  ${msg}`); } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const get = (p: string) => fetch(S + p).then((r) => r.json());
const until = async (f: () => Promise<boolean>, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await f()) return true; await sleep(150); } return false; };

const engine = await fetch(`http://127.0.0.1:${CFG.enginePort}/api/health`).then((r) => r.json()).catch(() => null);
if (engine?.status === 'running') { console.log('engine is running a scenario; pause it first'); process.exit(2); }
const reset = await fetch(`${S}/api/admin/reset`, { method: 'POST' });
ok(reset.ok, 'admin reset (localhost, demo flag) accepted');

const c = await mqtt.connectAsync(CFG.mqttUrl, { clientId: `e2e-${process.pid}` });
const base = Date.UTC(2026, 11, 20, 16, 10, 0);
const clock = (t: number) => c.publishAsync('sim/clock', JSON.stringify({ t, s: (t - base) / 1000, speed: 1 }));
await clock(base + 60_000);
const report = (o: Record<string, unknown>) => ({
  id: 'E2E-TRUCK', eventId: 'e2e00001', revision: 2, sequence: 1, state: 'HAZARD', lat: 13.173674, lon: 77.302821, speedKmph: 0, heading: 302,
  dark: true, manual: false, stoppedSince: (base + 40_000) / 1000, detectedAtMs: base + 40_000, ts: (base + 60_000) / 1000, tsMs: base + 60_000,
  queued: false, hdop: 0.9, carriageway: 'NB', chainageM: 10800, lateralM: -5.2, why: 'transition', pseudo: 'e2e0beef', fw: 'ts-core 1.0.0', ...o,
});

console.log('ingest');
await c.publishAsync('v1/trucks/E2E-TRUCK/status', JSON.stringify(report({})), { qos: 1 });
ok(await until(async () => (await get('/api/incidents')).length === 1), 'status report creates exactly one incident');
const inc = (await get('/api/incidents'))[0];
ok(inc?.state === 'HAZARD' && inc?.firstSource === 'DIRECT', `incident HAZARD via DIRECT (${inc?.state}/${inc?.firstSource})`);
ok((await get('/api/alerts')).some((a: any) => a.kind === 'NEW_HAZARD'), 'NEW_HAZARD patrol alert raised');

console.log('dedupe and ordering');
const st0 = await get('/api/status');
await c.publishAsync('v1/trucks/E2E-TRUCK/status', JSON.stringify(report({})), { qos: 1 });
ok(await until(async () => (await get('/api/status')).duplicates > st0.duplicates), 'identical report counted as duplicate');
await c.publishAsync('v1/trucks/E2E-TRUCK/status', JSON.stringify(report({ revision: 1, state: 'PROVISIONAL', sequence: 9 })), { qos: 1 });
ok(await until(async () => (await get('/api/status')).staleRevisions > st0.staleRevisions), 'older revision after newer counted stale');
ok((await get('/api/incidents'))[0]?.state === 'HAZARD', 'stale revision did not downgrade the incident');
await c.publishAsync('v1/mule/CAR-Z', JSON.stringify({ receiverId: 'CAR-Z', eventId: 'e2e00001', source: 'e2e0beef', revision: 2, state: 'CONFIRMED', lat: 13.173674, lon: 77.302821, approachHeading: 300, dark: true, manual: false, detectedAtMs: base + 40_000, lastBroadcastMs: base + 58_000, heardAtMs: base + 59_000, heardHop: 1, heardFrom: 'e2e0beef', uploadMs: base + 61_000, via: 'paired-phone', fw: 'ts-core 1.0.0' }), { qos: 1 });
ok(await until(async () => (await get('/api/incidents')).length === 1 && (await get('/api/incidents'))[0].reportCount >= 2), 'mule upload of the same event merges into the same incident');

console.log('acknowledgement');
const alerts = await get('/api/alerts');
const a1 = alerts[0];
const r1 = await fetch(`${S}/api/alerts/${a1.id}/ack`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ by: 'e2e-officer' }) });
ok(r1.status === 200, 'ack accepted');
const a1b = (await get('/api/alerts')).find((a: any) => a.id === a1.id);
ok(a1b?.acknowledgedBy === 'e2e-officer' && a1b?.acknowledgedAtMs >= base + 60_000, `ack stored with scenario-clock time (${a1b?.acknowledgedAtMs})`);
const r2 = await fetch(`${S}/api/alerts/${a1.id}/ack`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ by: 'e2e-officer' }) });
ok(r2.status === 409, 'second ack rejected with 409');
const r3 = await fetch(`${S}/api/alerts/${a1.id}/ack`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ by: '<script>' }) });
ok(r3.status === 400, 'ack with invalid officer id rejected');

console.log('isolation');
const before = await get('/api/status');
await c.publishAsync('obs/E2E-TRUCK/state', JSON.stringify({ to: 'HAZARD', eventId: 'iso00001' }), { qos: 1 });
await c.publishAsync('radio/tx/E2E-TRUCK', 'deadbeef', { qos: 1 });
await c.publishAsync('sim/truth', JSON.stringify({ vehicles: [] }), { qos: 1 });
await c.publishAsync('bridge/CAR-Z', JSON.stringify({ type: 'alert', eventId: 'iso00002' }), { qos: 1 });
await sleep(1200);
const after = await get('/api/status');
ok((await get('/api/incidents')).every((i: any) => !String(i.eventId).startsWith('iso')), 'observer/radio/truth/bridge messages created no incidents');
ok(after.accepted === before.accepted && after.rejected === before.rejected, 'server did not even parse them (accepted/rejected unchanged)');
ok(JSON.stringify(after.subscriptions) === JSON.stringify(['v1/trucks/+/status', 'v1/trucks/+/heartbeat', 'v1/mule/+', 'v1/sms/+']), 'server subscriptions are cloud topics only');

if (process.argv.includes('--downtime')) {
  console.log('cloud downtime (persistent session redelivery)');
  const pid = execSync('lsof -ti tcp:8080 -sTCP:LISTEN').toString().trim().split('\n')[0];
  process.kill(Number(pid), 'SIGTERM');
  ok(await until(async () => !(await fetch(`${S}/actuator/health`).then(() => true).catch(() => false)), 20000), 'server stopped');
  await c.publishAsync('v1/trucks/E2E-TRUCK/status', JSON.stringify(report({ eventId: 'e2e00002', sequence: 1, revision: 2 })), { qos: 1 });
  const log = fs.openSync(path.join(ROOT, '.run', 'server.log'), 'a');
  const p = spawn('java', ['-jar', 'target/truckshield-server-1.0.0.jar'], { cwd: path.join(ROOT, 'server'), detached: true, stdio: ['ignore', log, log] });
  p.unref();
  fs.writeFileSync(path.join(ROOT, '.run', 'server.pid'), String(p.pid));
  ok(await until(async () => (await fetch(`${S}/actuator/health`).then((r) => r.ok).catch(() => false)), 90000), 'server restarted');
  ok(await until(async () => (await get('/api/incidents').catch(() => [])).some((i: any) => i.eventId === 'e2e00002'), 15000), 'report published while server was down was delivered after restart');
}
await fetch(`${S}/api/admin/reset`, { method: 'POST' });
await c.endAsync();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
