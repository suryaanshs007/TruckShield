// Wokwi bridge: connects live Wokwi ESP32 boards to the local bus.
//
// The boards publish/subscribe under a namespace prefix ("<ns>/..."). This bridge copies an explicit
// allowlist of topics between "<ns>/..." on the board-side broker and the un-prefixed local topics:
//   down (local -> boards): sim/reset, sim/run, sim/mute, sim/dev/<id>/in, radio/rx/<id>, sim/ping/<id>
//   up   (boards -> local): sim/hello/<id>, sim/ack/<id>, sim/pong/<id>, radio/tx/<id>, obs/<id>/*, io/<id>, bridge/<id>,
//                           and cloud topics v1/trucks/<id>/*, v1/mule/<id>, v1/sms/<id>
// Cloud topics pass ONLY while the scenario's modelled cellular state for that device allows it (the
// same gate the native device host enforces); otherwise they are dropped and reported as violations.
//
// Modes
//   private (default): board-side broker = the local broker, reached from Wokwi via the Private IoT
//     Gateway (host.wokwi.internal). Nothing leaves this machine.
//   public: --broker mqtt://<public-host>:1883 --public. Only synthetic scenario data crosses it, under a
//     random namespace (>= 16 hex chars, generated if not given). No credentials, no real locations of
//     people, no server data. The operator must opt in explicitly; this script never does it by default.
//
// Usage: tsx src/wokwi-bridge.ts [--devices TRUCK-01,CAR-A,CAR-B] [--ns <namespace>] [--broker <url> --public]
// Then start the engine with TS_LIVE=<same ids> so the run waits for the live boards' hello.
import crypto from 'node:crypto';
import mqtt, { type MqttClient } from 'mqtt';
import { CFG } from './config';
import { log, noDelay } from './bus';

const args = process.argv.slice(2);
const opt = (k: string, d?: string) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const devices = (opt('devices') ?? (CFG.live.join(',') || 'TRUCK-01,CAR-A,CAR-B')).split(',').map((s) => s.trim()).filter(Boolean);
const remoteUrl = opt('broker') ?? CFG.mqttUrl;
const isLocal = /^(mqtts?|wss?):\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(remoteUrl);
if (!isLocal && !args.includes('--public')) {
  console.error(`refusing to use non-local broker ${remoteUrl} without --public (synthetic data only, explicit opt-in)`);
  process.exit(2);
}
const ns = opt('ns') ?? (isLocal ? 'ts-wokwi' : `ts-${crypto.randomBytes(8).toString('hex')}`);
if (!isLocal && !/^ts-[0-9a-f]{16,}$/.test(ns)) {
  console.error('public mode needs a random namespace like ts-<16+ hex chars>');
  process.exit(2);
}
const ID = /^[A-Z0-9-]{1,24}$/;
for (const d of devices) if (!ID.test(d)) { console.error(`bad device id ${d}`); process.exit(2); }

const local: MqttClient = mqtt.connect(CFG.mqttUrl, { clientId: `wokwi-bridge-l-${crypto.randomBytes(3).toString('hex')}`, reconnectPeriod: 1000 });
const remote: MqttClient = isLocal && remoteUrl === CFG.mqttUrl
  ? local
  : mqtt.connect(remoteUrl, { clientId: `${ns}-bridge`, reconnectPeriod: 2000, clean: true });

const cell: Record<string, number> = {};          // modelled cellular state per device (0 down, 1 sms, 2 data)
const stats = { down: 0, up: 0, cloud: 0, gated: 0 };

const downTopics = ['sim/reset', 'sim/run', 'sim/mute', ...devices.flatMap((d) => [`sim/dev/${d}/in`, `radio/rx/${d}`, `sim/ping/${d}`])];
const upFilters = devices.flatMap((d) => [`sim/hello/${d}`, `sim/ack/${d}`, `sim/pong/${d}`, `radio/tx/${d}`, `obs/${d}/+`, `io/${d}`, `bridge/${d}`, `v1/trucks/${d}/+`, `v1/mule/${d}`, `v1/sms/${d}`]);

local.on('connect', () => { noDelay(local); local.subscribe(downTopics, { qos: 0 }); log('wokwi-bridge', `local ${CFG.mqttUrl} connected`); });
if (remote !== local) remote.on('connect', () => { remote.subscribe(upFilters.map((t) => `${ns}/${t}`)); log('wokwi-bridge', `board broker ${remoteUrl} connected, namespace ${ns}`); });
else local.on('connect', () => local.subscribe(upFilters.map((t) => `${ns}/${t}`)));

local.on('message', (topic, buf, packet) => {
  if (topic.startsWith(`${ns}/`)) return onUp(topic.slice(ns.length + 1), buf);
  const m = topic.match(/^sim\/dev\/([^/]+)\/in$/);
  if (m) { try { const j = JSON.parse(buf.toString()); if (typeof j.cell === 'number') cell[m[1]] = j.cell; } catch { /* */ } }
  let out: Buffer | string = buf;
  if (topic === 'sim/run') {
    // Compact sim/run for ESP32 PubSubClient: keep only fields the boards inspect.
    try {
      const j = JSON.parse(buf.toString());
      out = JSON.stringify({
        runId: j.runId,
        status: j.status,
        scenario: j.scenario,
        seed: j.seed,
        devices: Array.isArray(j.devices)
          ? j.devices.map((d: any) => ({ id: d.id, role: d.role, backend: d.backend, hello: !!d.hello }))
          : [],
      });
    } catch { /* forward raw if unparseable */ }
  }
  remote.publish(`${ns}/${topic}`, out, { retain: !!packet.retain || topic === 'sim/run' || topic === 'sim/mute' });
  stats.down++;
});
if (remote !== local) remote.on('message', (topic, buf) => { if (topic.startsWith(`${ns}/`)) onUp(topic.slice(ns.length + 1), buf); });

function onUp(topic: string, buf: Buffer) {
  const id = devOf(topic);
  if (!id || !devices.includes(id)) return;
  if (topic.startsWith('v1/')) {
    const c = cell[id] ?? 0;
    const ok = c === 2 || (c === 1 && topic.startsWith('v1/sms/'));
    if (!ok) {
      stats.gated++;
      local.publish(`obs/${id}/violation`, JSON.stringify({ topic, cell: c, note: 'live board cloud publish while modelled link down: dropped by wokwi-bridge' }));
      return;
    }
    stats.cloud++;
    local.publish(topic, buf, { qos: 1 });
    return;
  }
  if (topic.startsWith('sim/hello/')) {
    log('wokwi-bridge', `hello from ${id}: ${buf.toString()}`);
  }
  local.publish(topic, buf);
  stats.up++;
}
function devOf(t: string): string | null {
  const p = t.split('/');
  if (p[0] === 'sim' || p[0] === 'radio') return p[2] ?? null;
  if (p[0] === 'obs' || p[0] === 'io' || p[0] === 'bridge') return p[1] ?? null;
  if (p[0] === 'v1') return p[1] === 'trucks' ? p[2] : p[2] ?? null;
  return null;
}

setInterval(() => log('wokwi-bridge', `down ${stats.down} up ${stats.up} cloud ${stats.cloud} gated ${stats.gated}`), 15000).unref();
log('wokwi-bridge', `devices ${devices.join(',')} · mode ${isLocal ? 'private (local broker)' : 'PUBLIC broker, synthetic data only'} · ns ${ns}`);
if (!isLocal) console.log(`\nBuild the boards with:\n  TS_WOKWI_BROKER=${new URL(remoteUrl).hostname} TS_WOKWI_NS=${ns} pio run -d firmware/esp32\n`);
const bye = () => { local.end(true); if (remote !== local) remote.end(true); process.exit(0); };
process.on('SIGINT', bye);
process.on('SIGTERM', bye);
