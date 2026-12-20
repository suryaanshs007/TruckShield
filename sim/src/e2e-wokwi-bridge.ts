// Live check of the Wokwi bridge against the local broker (no Wokwi account needed). A fake board
// (plain MQTT client under the bridge namespace) stands in for an ESP32; this verifies the bridge's
// allowlist, namespace mapping, cellular gate and mute forwarding, not the Wokwi simulator itself.
// Usage: tsx src/e2e-wokwi-bridge.ts   (stack must be running: scripts/start.sh)
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import mqtt from 'mqtt';
import { CFG, ROOT } from './config';

const NS = 'ts-wokwi-e2e';
const ID = 'ZZ-BRIDGE-TEST';
let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = '') => { (ok ? pass++ : fail++); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' · ' + detail : ''}`); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const bridge = spawn('npx', ['tsx', 'src/wokwi-bridge.ts', '--devices', ID, '--ns', NS], { cwd: `${ROOT}/sim`, stdio: ['ignore', 'pipe', 'pipe'] });
let bridgeOut = '';
bridge.stdout.on('data', (d) => (bridgeOut += d));
bridge.stderr.on('data', (d) => (bridgeOut += d));
await sleep(2500);

const seen: { topic: string; payload: string }[] = [];
const watcher = mqtt.connect(CFG.mqttUrl, { clientId: 'e2e-watch' });
const board = mqtt.connect(CFG.mqttUrl, { clientId: `${NS}-fakeboard` });
await Promise.all([new Promise((r) => watcher.on('connect', r)), new Promise((r) => board.on('connect', r))]);
watcher.subscribe([`obs/${ID}/+`, `v1/trucks/${ID}/+`, `sim/hello/${ID}`, `sim/pong/${ID}`, `radio/tx/${ID}`, `${NS}/#`]);
watcher.on('message', (t, b) => seen.push({ topic: t, payload: b.toString() }));
board.subscribe([`${NS}/sim/dev/${ID}/in`, `${NS}/sim/mute`, `${NS}/sim/ping/${ID}`]);
const boardGot: string[] = [];
board.on('message', (t) => boardGot.push(t));
await sleep(500);

// 1. downlink: scenario input reaches the board under the namespace
watcher.publish(`sim/dev/${ID}/in`, JSON.stringify({ t: 1, cell: 0, lux: 2 }));
await sleep(600);
check('down: sim/dev/<id>/in mapped to <ns>/sim/dev/<id>/in', boardGot.includes(`${NS}/sim/dev/${ID}/in`));

// 2. uplink allowlist: hello and radio frames are forwarded without the namespace
board.publish(`${NS}/sim/hello/${ID}`, JSON.stringify({ runId: 'e2e', backend: 'wokwi-live', fw: 'test', role: 'truck' }));
board.publish(`${NS}/radio/tx/${ID}`, 'A1B2');
await sleep(600);
check('up: hello forwarded', seen.some((s) => s.topic === `sim/hello/${ID}`));
check('up: radio frame forwarded', seen.some((s) => s.topic === `radio/tx/${ID}` && s.payload === 'A1B2'));

// 2b. roundtrip probe: engine ping reaches the board, the board's pong comes back (readiness = roundtrip)
watcher.publish(`sim/ping/${ID}`, JSON.stringify({ n: 7 }));
await sleep(600);
check('down: sim/ping/<id> mapped to <ns>/sim/ping/<id>', boardGot.includes(`${NS}/sim/ping/${ID}`));
board.publish(`${NS}/sim/pong/${ID}`, JSON.stringify({ n: 7, runId: 'e2e', up: 1, enrolled: true }));
await sleep(600);
check('up: pong forwarded', seen.some((s) => s.topic === `sim/pong/${ID}` && s.payload.includes('"n":7')));

// 3. cellular gate: modelled cell DOWN -> cloud publish dropped + violation reported
board.publish(`${NS}/v1/trucks/${ID}/heartbeat`, '{"test":"gate-down"}');
await sleep(600);
check('gate: cloud publish dropped while modelled cell DOWN', !seen.some((s) => s.topic === `v1/trucks/${ID}/heartbeat`));
check('gate: violation reported on obs/<id>/violation', seen.some((s) => s.topic === `obs/${ID}/violation`));

// 4. not on the allowlist: other devices' topics and arbitrary topics are ignored
board.publish(`${NS}/sim/hello/OTHER-01`, '{}');
board.publish(`${NS}/server/admin`, '{}');
await sleep(500);
check('allowlist: other device ids and other topics ignored', !seen.some((s) => s.topic === 'sim/hello/OTHER-01' || s.topic === 'server/admin'));

// 5. mute is forwarded to the boards (retained) so Wokwi buzzers obey "Mute all sounds"
const before = boardGot.filter((t) => t === `${NS}/sim/mute`).length;
const muteNow = await fetch(`http://127.0.0.1:${CFG.enginePort}/api/state`).then((r) => r.json()).then((s: any) => !!s.muted).catch(() => false);
watcher.publish('sim/mute', JSON.stringify({ muted: muteNow, t: Date.now(), e2e: true }), { retain: true });
await sleep(600);
check('mute: sim/mute forwarded to <ns>/sim/mute', boardGot.filter((t) => t === `${NS}/sim/mute`).length > before);

// 6. live mode only (launcher-managed boards): a board connection from a process that is not a TruckShield
//    board VS Code instance is refused by the broker, and the engine refuses native fallback.
const instanceFile = path.join(ROOT, '.run', 'wokwi-instance.json');
const st: any = await fetch(`http://127.0.0.1:${CFG.enginePort}/api/state`).then((r) => r.json()).catch(() => null);
const liveMode = !!st?.devices?.some((d: any) => d.backend === 'wokwi-live');
if (liveMode && fs.existsSync(instanceFile)) {
  const impostor = mqtt.connect(CFG.mqttUrl, { clientId: 'ts-wokwi-CAR-B-e2e00000', reconnectPeriod: 0, connectTimeout: 4000 });
  const res = await new Promise<string>((resolve) => {
    impostor.on('connect', () => resolve('accepted'));
    impostor.on('error', (e) => resolve(`refused: ${e.message}`));
    setTimeout(() => resolve('timeout'), 5000);
  });
  impostor.end(true);
  check('guard: board connection from outside the TruckShield board instances refused', res.startsWith('refused'), res);
  const fb = await fetch(`http://127.0.0.1:${CFG.enginePort}/api/control`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'fallback', device: 'CAR-B' }) });
  check('live mode: engine refuses native fallback (409)', fb.status === 409 && st.fallbackAllowed === false, `HTTP ${fb.status}`);
} else {
  console.log('(live Wokwi mode not active: skipping broker guard + fallback refusal checks)');
}

console.log(`\nwokwi-bridge e2e: ${pass} passed, ${fail} failed`);
// leave the retained namespace topics clean
for (const t of [`${NS}/sim/mute`, `${NS}/sim/run`]) watcher.publish(t, '', { retain: true });
await sleep(300);
bridge.kill('SIGTERM');
watcher.end(true); board.end(true);
if (fail) console.log(bridgeOut.slice(-1500));
process.exit(fail ? 1 : 0);
