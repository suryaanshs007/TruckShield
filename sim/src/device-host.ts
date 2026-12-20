// Device host: runs the SHARED firmware core (native build) for every device the scenario does not
// assign to a live Wokwi board, and bridges its line protocol to the same MQTT topics Wokwi uses.
// It also ENFORCES the modelled cellular gate: a cloud publish while the device's modelled link is
// down is dropped and reported as a violation (it never reaches the server).
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import readline from 'node:readline';
import type { MqttClient } from 'mqtt';
import { CFG } from './config';
import { connect, pubJson, log } from './bus';
import { hashSeed } from './rng';

interface Child { id: string; role: string; p: ChildProcessWithoutNullStreams; cell: number; now: number; ready: boolean; fw?: string }
let muted = false; // retained sim/mute; forwarded to every firmware instance (buzzer mute)

const client: MqttClient = await connect('device-host');
let runId = '';
let children = new Map<string, Child>();

function killAll() {
  for (const c of children.values()) { c.p.removeAllListeners('exit'); c.p.kill('SIGKILL'); }
  children = new Map();
}

function spawnDevice(id: string, role: string, seed: number) {
  if (!fs.existsSync(CFG.fwBin)) {
    log('devices', `ERROR: native firmware host binary missing (${CFG.fwBin}); run: make -C firmware/host`);
    return;
  }
  const p = spawn(CFG.fwBin, ['--role', role, '--id', id, '--seed', String(seed)], { stdio: ['pipe', 'pipe', 'pipe'] });
  const c: Child = { id, role, p, cell: 2, now: 0, ready: false };
  children.set(id, c);
  if (muted) p.stdin.write('mute 1\n');
  const myRun = runId;
  const rl = readline.createInterface({ input: p.stdout });
  rl.on('line', (line) => {
    if (myRun !== runId) return;
    const sp = line.indexOf(' ');
    const kind = sp < 0 ? line : line.slice(0, sp);
    const rest = sp < 0 ? '' : line.slice(sp + 1);
    const withT = (j: string) => (j.endsWith('}') ? `${j.slice(0, -1)},"t":${c.now}}` : j);
    switch (kind) {
      case 'ready':
        c.ready = true; c.fw = rest.split(' ').slice(2).join(' ');
        pubJson(client, `sim/hello/${id}`, { runId, backend: 'local-firmware', fw: c.fw, role });
        break;
      case 'ack': client.publish(`sim/ack/${id}`, `{"t":${rest}}`); break;
      case 'radio': client.publish(`radio/tx/${id}`, rest); break;
      case 'obs': {
        const k = rest.indexOf(' ');
        client.publish(`obs/${id}/${rest.slice(0, k)}`, withT(rest.slice(k + 1)));
        break;
      }
      case 'io': client.publish(`io/${id}`, withT(rest)); break;
      case 'bridge': client.publish(`bridge/${id}`, withT(rest)); break;
      case 'cloud': {
        const k = rest.indexOf(' ');
        const topic = rest.slice(0, k);
        const allowed = c.cell === 2 || (c.cell === 1 && topic.startsWith('v1/sms/'));
        if (!allowed) {
          client.publish(`obs/${id}/violation`, JSON.stringify({ topic, cell: c.cell, t: c.now, note: 'cloud publish while modelled link down: dropped' }));
          log('devices', `VIOLATION ${id} published ${topic} with cell=${c.cell} (dropped)`);
        } else {
          client.publish(topic, rest.slice(k + 1), { qos: 1 });
        }
        break;
      }
      default: break;
    }
  });
  p.stderr.on('data', (d) => log(`fw:${id}`, d.toString().trim()));
  p.on('exit', (code) => {
    if (myRun !== runId) return;
    log('devices', `${id} exited code=${code}`);
    pubJson(client, `obs/${id}/crash`, { code, t: c.now });
  });
}

function onReset(m: any) {
  if (m.runId === runId) return;
  runId = m.runId;
  killAll();
  const seedBase = hashSeed(m.scenario ?? '', m.seed ?? 0);
  for (const d of m.devices ?? []) {
    if (d.backend !== 'local-firmware') continue;
    spawnDevice(d.id, d.role, (seedBase ^ hashSeed(d.id)) >>> 0);
  }
  log('devices', `run ${runId}: local firmware for ${[...children.keys()].join(', ') || '(none)'}`);
}

client.subscribe(['sim/reset', 'sim/run', 'sim/dev/+/in', 'radio/rx/+', 'sim/cmd/+', 'sim/mute']);
client.on('message', (topic, buf) => {
  const parts = topic.split('/');
  if (topic === 'sim/mute') {
    try { muted = !!JSON.parse(buf.toString()).muted; } catch { return; }
    for (const c of children.values()) c.p.stdin.write(`mute ${muted ? 1 : 0}\n`);
    log('devices', `buzzer mute ${muted ? 'ON' : 'OFF'} -> ${children.size} firmware instance(s)`);
    return;
  }
  if (topic === 'sim/reset' || topic === 'sim/run') {
    try {
      const m = JSON.parse(buf.toString());
      if (topic === 'sim/reset' || (m.status === 'waiting-devices' && m.runId !== runId)) onReset(m);
      else if (m.status === 'waiting-devices') {
        // re-announce only devices the engine has not heard (e.g. engine restarted)
        const missing = new Set((m.devices ?? []).filter((d: any) => !d.hello).map((d: any) => d.id));
        for (const c of children.values()) if (c.ready && missing.has(c.id)) pubJson(client, `sim/hello/${c.id}`, { runId, backend: 'local-firmware', fw: c.fw, role: c.role });
      }
    } catch { /* ignore */ }
    return;
  }
  if (parts[0] === 'radio' && parts[1] === 'rx') {
    const c = children.get(parts[2]);
    if (c) c.p.stdin.write(`rx ${buf.toString().trim()}\n`);
    return;
  }
  if (parts[0] === 'sim' && parts[1] === 'dev') {
    const c = children.get(parts[2]);
    if (!c) return;
    const m = JSON.parse(buf.toString());
    let s = '';
    if (m.gps) s += `gps ${m.t} ${m.gps.lat.toFixed(7)} ${m.gps.lon.toFixed(7)} ${m.gps.kmh.toFixed(2)} ${m.gps.hdg.toFixed(1)} ${m.gps.hdop.toFixed(2)} ${m.gps.valid ? 1 : 0}\n`;
    if (m.lux !== undefined) s += `lux ${m.lux}\n`;
    if (m.cell !== undefined && m.cell !== c.cell) { c.cell = m.cell; s += `cell ${m.cell}\n`; }
    if (m.btn) s += 'btn\n';
    c.now = m.t;
    s += `t ${m.t}\n`;
    c.p.stdin.write(s);
  }
});

const bye = () => { killAll(); process.exit(0); };
process.on('SIGINT', bye);
process.on('SIGTERM', bye);
log('devices', `device host up; firmware ${CFG.fwBin}; live boards excluded: ${CFG.live.join(',') || 'none'}`);
