// Recorder: writes every observable stream of a run to runs/<runId>/events.jsonl for analysis and
// labelled replay. It records the patrol-facing cloud uploads (v1/#) separately from observer-only
// instrumentation so replays can show both, and analyses the run when it finishes or is reset.
import fs from 'node:fs';
import path from 'node:path';
import type { MqttClient } from 'mqtt';
import { CFG } from './config';
import { connect, log } from './bus';
import { analyze } from './analyzer';

const client: MqttClient = await connect('recorder');
let runId = '';
let out: fs.WriteStream | null = null;
let dir = '';
let lastT = 0;
let count = 0;
let analysed = new Set<string>();

async function finish(prevDir: string, prevRun: string, why: string, stream: fs.WriteStream | null) {
  if (!prevDir || analysed.has(prevRun)) return;
  analysed.add(prevRun);
  if (stream === out) out = null;
  await new Promise<void>((r) => (stream && !stream.writableEnded ? stream.end(r) : r()));
  try {
    const s = await analyze(prevDir);
    log('recorder', `${prevRun} analysed (${why}): ${s.verdict} — ${s.checks.filter((c) => c.pass).length}/${s.checks.filter((c) => c.pass !== null).length} checks`);
  } catch (e) { log('recorder', `analysis failed for ${prevRun}: ${(e as Error).message}`); }
}

function open(newRun: string) {
  dir = path.join(CFG.runsDir, newRun);
  fs.mkdirSync(dir, { recursive: true });
  out = fs.createWriteStream(path.join(dir, 'events.jsonl'), { flags: 'a' });
  runId = newRun;
  count = 0;
  log('recorder', `recording ${newRun} -> ${dir}`);
}

client.subscribe(['sim/run', 'sim/reset', 'sim/truth', 'sim/dev/+/in', 'obs/#', 'io/#', 'bridge/#', 'v1/#', 'radio/tx/+'], { qos: 0 });
client.on('message', async (topic, buf) => {
  const raw = buf.toString();
  let p: any = raw;
  if (raw.startsWith('{') || raw.startsWith('[')) { try { p = JSON.parse(raw); } catch { /* keep raw */ } }
  if (topic === 'sim/run' && p.runId && p.runId !== runId) {
    const prevDir = dir, prevRun = runId, prevStream = out;
    out = null;
    open(p.runId);
    void finish(prevDir, prevRun, 'reset', analysed.has(prevRun) ? null : prevStream);
  }
  if (!out) return;
  if (topic.startsWith('sim/dev/') && !p.gps && !p.btn) return; // keep sensor fixes and button presses only
  // background traffic is recorded at 2 Hz; equipped vehicles at the full 10 Hz
  if (topic === 'sim/truth' && !p.full) p = { ...p, vehicles: p.vehicles.filter((v: any) => !v.bg) };
  if (typeof p === 'object' && p && typeof p.t === 'number') lastT = p.t;
  out.write(JSON.stringify({ w: Date.now(), tp: topic, t: typeof p === 'object' && p?.t ? p.t : lastT, p }) + '\n');
  count++;
  if (topic === 'sim/run' && p.status === 'finished') {
    const d = dir, r = runId, st = out;
    setTimeout(() => void finish(d, r, 'finished', st), 2500);
  }
});
process.on('SIGINT', async () => { if (out) out.end(); process.exit(0); });
process.on('SIGTERM', async () => { if (out) out.end(); process.exit(0); });
log('recorder', `runs dir ${CFG.runsDir}`);
