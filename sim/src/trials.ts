// Trial runner: drives the running stack through scenarios/seeds via the engine control API and
// aggregates the analyzer verdicts + delivery statistics into runs/trials-<stamp>.json (and .md).
// Usage: tsx src/trials.ts [scenario[:seed[,seed..]] ...]   default: every scenario once + relay seeds
import fs from 'node:fs';
import path from 'node:path';
import { CFG } from './config';

const API = `http://127.0.0.1:${CFG.enginePort}`;
const post = (p: string, b: unknown) => fetch(API + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
const get = (p: string) => fetch(API + p).then((r) => r.json());
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const args = process.argv.slice(2);
const plan: { scenario: string; seed?: number }[] = [];
if (args.length) {
  for (const a of args) {
    const [s, seeds] = a.split(':');
    if (seeds) for (const x of seeds.split(',')) plan.push({ scenario: s, seed: Number(x) });
    else plan.push({ scenario: s });
  }
} else {
  for (const s of ['relay-main', 'no-relay', 'opposite', 'safe-stop', 'jam', 'dense', 'loss-5', 'loss-20', 'faults']) plan.push({ scenario: s });
}

const results: any[] = [];
await post('/api/control', { action: 'speed', value: 0 });
for (const step of plan) {
  const t0 = Date.now();
  const meta = await post('/api/control', { action: 'reset', scenario: step.scenario, seed: step.seed, autoplay: true });
  const runId = meta.runId;
  process.stdout.write(`${runId} ... `);
  for (;;) {
    await sleep(1000);
    const h = await get('/api/health');
    if (h.runId !== runId) throw new Error('run changed underneath');
    if (h.status === 'finished') break;
    if (Date.now() - t0 > 10 * 60_000) throw new Error('timeout');
  }
  let summary: any = null;
  for (let i = 0; i < 30 && !summary; i++) {
    await sleep(1000);
    const r = await fetch(`${API}/api/runs/${runId}/summary`);
    if (r.ok) summary = await r.json();
  }
  const wall = ((Date.now() - t0) / 1000).toFixed(1);
  if (!summary) { console.log(`no summary (${wall} s)`); results.push({ runId, scenario: step.scenario, verdict: 'NO-SUMMARY' }); continue; }
  console.log(`${summary.verdict}  (${summary.checks.filter((c: any) => c.pass).length}/${summary.checks.filter((c: any) => c.pass !== null).length} checks, ${wall} s wall)`);
  for (const c of summary.checks) if (c.pass === false) console.log(`    FAIL ${c.desc} — ${c.detail}`);
  const pB = summary.packetPaths.find((p: any) => p.device === 'CAR-B');
  results.push({
    runId, scenario: summary.scenario, seed: summary.seed, verdict: summary.verdict, checks: summary.checks,
    geometry: summary.geometry, radioStats: summary.radioStats, verdicts: summary.verdicts, latencyMs: summary.latencyMs,
    B: pB ? { received: pB.received, hop: pB.hop, distM: pB.distToTruckM_truth, s: pB.s, endToEndMs: pB.endToEndMs, alertS: pB.alert?.s, alertDistM: pB.alert?.forwardDistM } : null,
    uploads: summary.uploads, patrol: summary.patrol?.queried ? { forEvent: summary.patrol.forEvent, total: summary.patrol.totalIncidents, classification: summary.patrol.incident?.classification } : null,
    wallS: Number(wall),
  });
}
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const out = path.join(CFG.runsDir, `trials-${stamp}.json`);
fs.writeFileSync(out, JSON.stringify(results, null, 2));
const md = ['| Run | Verdict | Checks | B first receipt | Radio tx/deliv/drop/coll |', '|---|---|---|---|---|',
  ...results.map((r) => `| ${r.runId} | ${r.verdict} | ${r.checks ? `${r.checks.filter((c: any) => c.pass).length}/${r.checks.filter((c: any) => c.pass !== null).length}` : '-'} | ${r.B?.received ? `hop ${r.B.hop}, ${r.B.distM} m, t=${r.B.s}s` : 'none'} | ${r.radioStats ? `${r.radioStats.tx}/${r.radioStats.delivered}/${r.radioStats.dropped}/${r.radioStats.collisions}` : '-'} |`)];
fs.writeFileSync(out.replace(/\.json$/, '.md'), md.join('\n') + '\n');
console.log(`\nwrote ${out}`);
const failed = results.filter((r) => r.verdict !== 'PASS').length;
process.exit(failed ? 1 : 0);
