// Local MQTT broker (aedes): TCP for devices/server, WebSocket for the observer and phone bridge.
// Observer clients (id prefix "observer-") are read-only. Credential-free, binds to localhost only.
import net from 'node:net';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { Aedes } from 'aedes';
import { WebSocketServer, createWebSocketStream } from 'ws';
import { CFG, ROOT } from './config';
import { log } from './bus';

const host = process.env.BROKER_HOST ?? '127.0.0.1';
// ---- live Wokwi board guard ------------------------------------------------------------------------
// Each live board reaches this broker through the Wokwi gateway inside a VS Code extension host. The
// launcher runs each board in its own dedicated, unthrottled VS Code instance (--user-data-dir under the base
// dir recorded in .run/wokwi-instance.json). A connection whose extension host does NOT belong to one (e.g.
// a stale, throttled copy still open in the user's normal VS Code) is refused, so there is never more than
// one firmware instance per device id. A reconnecting board replaces its own previous (dead) session.
// Without an instance file (manual runs), any board is accepted and the newest connection wins.
const BOARD_DIR = path.join(ROOT, '.run', 'wokwi-board');
const INSTANCE_FILE = path.join(ROOT, '.run', 'wokwi-instance.json');
function dedicatedBaseDir(): string | null {
  try { return JSON.parse(fs.readFileSync(INSTANCE_FILE, 'utf8')).baseDir ?? null; } catch { return null; }
}
/** command lines of pid and its ancestors (ext host -> utility parent -> VS Code main) */
function ancestry(pid: number): Promise<string[]> {
  return new Promise((resolve) => {
    const out: string[] = [];
    const step = (p: number, depth: number) => {
      if (p <= 1 || depth > 4) return resolve(out);
      execFile('ps', ['-o', 'ppid=,command=', '-p', String(p)], { timeout: 2000 }, (err, so) => {
        const line = String(so ?? '').trim();
        if (err || !line) return resolve(out);
        const m = line.match(/^(\d+)\s+(.*)$/);
        if (!m) return resolve(out);
        out.push(m[2]);
        step(Number(m[1]), depth + 1);
      });
    };
    step(pid, 0);
  });
}
function wokwiDeviceOf(clientId: string): string | null {
  const m = clientId.match(/^ts-wokwi-(TRUCK-01|CAR-A|CAR-B)-[0-9a-f]+$/);
  return m ? m[1] : null;
}
function registeredPid(dev: string): number | null {
  try {
    const st = JSON.parse(fs.readFileSync(path.join(BOARD_DIR, `${dev}.json`), 'utf8'));
    if (typeof st.pid !== 'number' || Date.now() - Number(st.updatedAt || 0) > 15000) return null;
    try { process.kill(st.pid, 0); } catch { return null; }
    return st.pid;
  } catch { return null; }
}
function peerPid(sock: any): Promise<number | null> {
  const port = sock?.remotePort;
  if (!port || process.platform === 'win32') return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile('lsof', ['-nP', `-iTCP@127.0.0.1:${port}`, '-sTCP:ESTABLISHED', '-Fp'], { timeout: 3000 }, (err, out) => {
      if (err && !out) return resolve(null);
      const pids = String(out).split('\n').filter((l) => l.startsWith('p')).map((l) => Number(l.slice(1))).filter((p) => p && p !== process.pid);
      resolve(pids[0] ?? null);
    });
  });
}
const wokwiClients = new Map<string, { id: string; deviceId: string; connectedAt: number; pid: number | null; client: any }>();

const broker = await Aedes.createBroker({
  id: 'truckshield-local',
  authenticate: (client, _u, _p, cb) => {
    const dev = client?.id ? wokwiDeviceOf(client.id) : null;
    if (!dev) return cb(null, true);
    void peerPid((client as any).conn).then(async (pid) => {
      const base = dedicatedBaseDir();
      if (base && pid !== null) {
        const chain = await ancestry(pid);
        if (!chain.some((cmd) => cmd.includes(`--user-data-dir ${base}/`) || cmd.includes(`--user-data-dir=${base}/`))) {
          log('broker', `REFUSED ${client.id}: ${dev} board from pid ${pid} is not in a TruckShield Wokwi board VS Code instance (${base}/*) - stale/duplicate board window`);
          const e: any = new Error('not the TruckShield Wokwi board instance'); e.returnCode = 5;
          return cb(e, false);
        }
      }
      // single firmware instance per device: a reconnecting board replaces its own dead session
      for (const c of wokwiClients.values()) {
        if (c.deviceId === dev && c.id !== client.id) {
          log('broker', `replacing previous ${dev} connection ${c.id} (pid ${c.pid}) with ${client.id} (pid ${pid})`);
          try { c.client.close(); } catch { /* already gone */ }
          wokwiClients.delete(c.id);
        }
      }
      pendingPid.set(client.id, pid);
      cb(null, true);
    });
  },
  authorizePublish: (client, packet, cb) => {
    const id = client?.id ?? '';
    if (id.startsWith('observer-')) return cb(new Error('observer is read-only'));
    // the phone app may publish only its own simulated bridge acknowledgements
    if (id.startsWith('phone-') && !packet.topic.startsWith('phone/')) return cb(new Error('phone may not publish ' + packet.topic));
    cb(null);
  },
});
// TCP_NODELAY: lockstep ticks are many tiny packets; Nagle + delayed ACK would add a stall to each one
const tcp = net.createServer((sock) => { sock.setNoDelay(true); broker.handle(sock); });
tcp.listen(CFG.mqttPort, host, () => log('broker', `MQTT tcp ${host}:${CFG.mqttPort}`));
const pendingPid = new Map<string, number | null>();
const httpServer = http.createServer((q, r) => {
  if (q.url === '/clients') {
    const byDevice: Record<string, Array<{ clientId: string; connectedAt: number; pid: number | null; registered: boolean }>> = {};
    for (const c of wokwiClients.values()) {
      (byDevice[c.deviceId] ??= []).push({ clientId: c.id, connectedAt: c.connectedAt, pid: c.pid, registered: c.pid !== null && c.pid === registeredPid(c.deviceId) });
    }
    r.writeHead(200, { 'content-type': 'application/json' });
    r.end(JSON.stringify({ ok: true, wokwi: byDevice }));
    return;
  }
  r.writeHead(200, { 'content-type': 'text/plain' });
  r.end('truckshield broker ok\n');
});
const wss = new WebSocketServer({ server: httpServer, handleProtocols: (p) => (p.has('mqtt') ? 'mqtt' : false) });
wss.on('connection', (ws) => broker.handle(createWebSocketStream(ws) as any));
httpServer.listen(CFG.mqttWsPort, host, () => log('broker', `MQTT ws  ${host}:${CFG.mqttWsPort}`));
broker.on('client', (c) => {
  const dev = c?.id ? wokwiDeviceOf(c.id) : null;
  if (dev) {
    const pid = pendingPid.get(c.id) ?? null;
    pendingPid.delete(c.id);
    wokwiClients.set(c.id, { id: c.id, deviceId: dev, connectedAt: Date.now(), pid, client: c });
    log('broker', `wokwi client connected ${c.id} (${dev}, pid ${pid ?? '?'}, active=${[...wokwiClients.values()].filter((x) => x.deviceId === dev).length})`);
  }
});
broker.on('clientDisconnect', (c) => {
  if (c?.id && wokwiClients.has(c.id)) {
    const dev = wokwiClients.get(c.id)!.deviceId;
    wokwiClients.delete(c.id);
    log('broker', `wokwi client disconnected ${c.id} (${dev})`);
  }
});
broker.on('clientError', (c, e) => log('broker', 'client error', c?.id, e.message));
const shutdown = () => { tcp.close(); httpServer.close(); broker.close(() => process.exit(0)); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
