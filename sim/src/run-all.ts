// One-command simulation stack: broker, radio model, scenario engine, firmware device host, recorder.
// Usage: tsx src/run-all.ts [--no-broker]   (env: TS_SCENARIO, TS_SPEED, TS_LIVE, TS_AUTOPLAY)
import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { ROOT } from './config';

const procs: ChildProcess[] = [];
const tsx = path.join(ROOT, 'sim', 'node_modules', '.bin', 'tsx');
function run(name: string, file: string, delayMs = 0) {
  setTimeout(() => {
    const p = spawn(tsx, [path.join(ROOT, 'sim', 'src', file)], { stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
    const pre = (d: Buffer) => d.toString().split('\n').filter(Boolean).forEach((l) => console.log(`${name.padEnd(8)}| ${l}`));
    p.stdout!.on('data', pre);
    p.stderr!.on('data', pre);
    p.on('exit', (c) => console.log(`${name.padEnd(8)}| exited ${c}`));
    procs.push(p);
  }, delayMs);
}
const noBroker = process.argv.includes('--no-broker');
if (!noBroker) run('broker', 'broker.ts');
run('recorder', 'recorder.ts', 700);
run('radio', 'radio-sim.ts', 800);
run('devices', 'device-host.ts', 800);
run('engine', 'scenario-engine.ts', 1400);
if (process.env.TS_LIVE) run('wokwi', 'wokwi-bridge.ts', 900);
const stop = () => { procs.forEach((p) => p.kill('SIGTERM')); setTimeout(() => process.exit(0), 400); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
