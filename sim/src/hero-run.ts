// Records the "hero" run used by the product video and demo: relay-main, seed 48, in lockstep at
// maximum speed. When the patrol alert appears on the cloud server, the run is paused, advanced
// 9 s of scenario time, and a patrol officer acknowledges the alert through the real REST API
// (an operator action, logged by the server with its scenario-clock timestamp). Then the run finishes
// and the recorder stores events.jsonl + summary.json (with the server's records) under runs/.
import { CFG } from './config';

const E = `http://127.0.0.1:${CFG.enginePort}`;
const S = CFG.serverUrl;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const post = (u: string, b: unknown = {}) => fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
const get = (u: string) => fetch(u).then((r) => r.json());

const scenario = process.argv[2] ?? 'relay-main';
const seed = Number(process.argv[3] ?? 48);
const officer = process.env.PATROL_OFFICER ?? 'patrol-unit-7';
const ackDelayS = Number(process.env.ACK_DELAY_S ?? 9);

const meta = await post(`${E}/api/control`, { action: 'reset', scenario, seed, autoplay: false });
const runId: string = meta.runId;
console.log(`hero run ${runId}`);
for (let i = 0; i < 200; i++) { const h = await get(`${E}/api/health`); if (h.status === 'ready') break; await sleep(100); }
await post(`${E}/api/control`, { action: 'speed', value: 0 });
await post(`${E}/api/control`, { action: 'play' });
let alertId: number | null = null;
for (;;) {
  const al = (await get(`${S}/api/alerts`)) as any[];
  if (al.length) { alertId = al[0].id; break; }
  const h = await get(`${E}/api/health`);
  if (h.status === 'finished') break;
  await sleep(15);
}
if (alertId !== null) {
  await post(`${E}/api/control`, { action: 'pause' });
  const st = await get(`${E}/api/state`);
  console.log(`patrol alert #${alertId} at T+${st.elapsedS.toFixed(1)} s; officer acknowledges ${ackDelayS} s later`);
  for (let i = 0; i < ackDelayS * 10; i++) await post(`${E}/api/control`, { action: 'step' });
  const ack = await post(`${S}/api/alerts/${alertId}/ack`, { by: officer });
  console.log('ack ->', JSON.stringify(ack));
  await post(`${E}/api/control`, { action: 'play' });
}
for (;;) { const h = await get(`${E}/api/health`); if (h.status === 'finished') break; await sleep(200); }
let s: any = null;
for (let i = 0; i < 60 && !s; i++) { await sleep(500); const r = await fetch(`${E}/api/runs/${runId}/summary`); if (r.ok) s = await r.json(); }
if (!s) { console.log('summary not written'); process.exit(1); }
console.log(`${runId}: ${s.verdict} (${s.checks.filter((c: any) => c.pass).length}/${s.checks.filter((c: any) => c.pass !== null).length})`);
console.log('patrol alerts:', JSON.stringify(s.patrol?.alerts));
console.log('first warnings:', JSON.stringify(s.warnings));
