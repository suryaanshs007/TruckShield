#!/usr/bin/env node
// Opens, starts and verifies the live Wokwi ESP32 boards (TRUCK-01, CAR-A, CAR-B) in VS Code.
//
// Why dedicated VS Code instances: the Wokwi simulator runs inside a webview (a wokwi.com iframe) of the VS
// Code window. Chromium throttles hidden/occluded windows on macOS; when the browser covers the board windows
// the simulated ESP32s slow to ~1 event per minute, miss every scenario tick and drop off MQTT (measured:
// LDR obs every 2.2 s while visible, then ~100 s gaps and keep-alive timeouts once covered). Normal VS Code
// windows cannot opt out of that at runtime, so each board runs in its OWN small VS Code instance
// (--user-data-dir ~/.truckshield/wokwi-boards/<board>) started with Chromium's background/occlusion
// throttling disabled. One instance per board (not one instance with three windows) because Chromium puts
// same-site iframes into ONE shared renderer process: three wokwi.com simulators then share a single thread
// (measured: one renderer pegged at ~100% CPU, ~3.5 lockstep ticks/s). The user's normal VS Code instance and
// windows are not touched.
//
// - Copies ONLY the user's Wokwi license entry (still encrypted by VS Code; never decrypted here) from the
//   default VS Code profile into each board profile, once, so the license prompt does not reappear.
// - Never bypasses Workspace Trust; an untrusted board window is reported with the exact click needed.
// - Reuses already-open board windows (no duplicates) and leaves already-live boards running.
// - "Live" means a FRESH ROUNDTRIP through the real firmware (engine sim/ping -> board sim/pong for the
//   current run), never just a hello.
// - Exits non-zero with per-board diagnostics if a board is not live in time. Never starts native firmware.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RUN_DIR = path.join(ROOT, '.run');
const BOARD_DIR = path.join(RUN_DIR, 'wokwi-board');
const TRIGGERS_DIR = path.join(RUN_DIR, 'wokwi-board-triggers');
const INSTANCE_FILE = path.join(RUN_DIR, 'wokwi-instance.json');
const LEGACY_DIRS = [path.join(RUN_DIR, 'wokwi-triggers'), path.join(RUN_DIR, 'wokwi-windows')];
const HELPER_EXT_PATH = path.join(ROOT, 'tools', 'wokwi-autostart');
const HELPER_PKG = JSON.parse(fs.readFileSync(path.join(HELPER_EXT_PATH, 'package.json'), 'utf8'));
const HELPER_EXT_ID = `${HELPER_PKG.publisher}.${HELPER_PKG.name}`;
const HELPER_EXT_VERSION = HELPER_PKG.version;
const HELPER_VSIX_PATH = path.join(HELPER_EXT_PATH, `${HELPER_PKG.name}-${HELPER_EXT_VERSION}.vsix`);
const BASE_DIR = path.resolve(process.env.TS_WOKWI_VSCODE_BASE || path.join(os.homedir(), '.truckshield', 'wokwi-boards'));
const profileDir = (id) => path.join(BASE_DIR, BOARD_MAP[id].folderName);
// an earlier layout ran all three boards in one instance here; it is retired (quit gracefully) on launch
const RETIRED_PROFILE_DIRS = [path.join(os.homedir(), '.truckshield', 'vscode-wokwi')];
const DEFAULT_STATE_DB = process.platform === 'darwin'
  ? path.join(os.homedir(), 'Library', 'Application Support', 'Code', 'User', 'globalStorage', 'state.vscdb')
  : path.join(os.homedir(), '.config', 'Code', 'User', 'globalStorage', 'state.vscdb');
const LICENSE_KEY = 'secret://{"extensionId":"wokwi.wokwi-vscode","key":"wokwiLicense"}';
// Chromium switches for the dedicated instance only (passed through by the VS Code CLI to Electron).
const CHROMIUM_FLAGS = [
  '--disable-renderer-backgrounding',
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  '--disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling',
];

const BOARD_MAP = {
  'TRUCK-01': { id: 'TRUCK-01', folderName: 'truck-unit', fwEnv: 'wokwi-truck' },
  'CAR-A': { id: 'CAR-A', folderName: 'car-receiver-a', fwEnv: 'wokwi-car-a' },
  'CAR-B': { id: 'CAR-B', folderName: 'car-receiver-b', fwEnv: 'wokwi-car-b' },
};
for (const b of Object.values(BOARD_MAP)) b.folder = path.join(ROOT, 'wokwi', b.folderName);

const args = process.argv.slice(2);
const opt = (k, d) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : d;
};
const hasFlag = (k) => args.includes(`--${k}`);
const devices = opt('devices', process.env.TS_LIVE || 'TRUCK-01,CAR-A,CAR-B').split(',').map((s) => s.trim()).filter(Boolean);
const waitSeconds = Math.max(10, Number(opt('wait', process.env.TS_WOKWI_WAIT_S || '120')));
const forceRestart = hasFlag('force-restart');
const engineUrl = opt('engine-url', process.env.ENGINE_URL || 'http://127.0.0.1:8790');
const brokerHttpUrl = opt('broker-url', process.env.BROKER_HTTP_URL || 'http://127.0.0.1:9001');

const say = (m) => process.stdout.write(`\x1b[1m[truckshield]\x1b[0m ${m}\n`);
const warn = (m) => process.stderr.write(`\x1b[1;33m[truckshield] WARN:\x1b[0m ${m}\n`);
const fail = (m) => process.stderr.write(`\x1b[1;31m[truckshield] ERROR:\x1b[0m ${m}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readJsonSafe(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
}
function writeJsonAtomic(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, p);
}
function pidAlive(pid) {
  if (typeof pid !== 'number' || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}
async function fetchJson(url) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(2500) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

function findVsCodeBin() {
  const c = [process.env.TS_VSCODE_BIN, '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code', '/usr/local/bin/code', '/opt/homebrew/bin/code'].filter(Boolean);
  for (const p of c) { try { fs.accessSync(p, fs.constants.X_OK); return p; } catch { /* next */ } }
  const w = spawnSync('which', ['code'], { encoding: 'utf8' });
  return w.status === 0 && w.stdout.trim() ? w.stdout.trim() : null;
}
function extDirHas(prefix) {
  try { return fs.readdirSync(path.join(os.homedir(), '.vscode', 'extensions')).find((e) => e.startsWith(prefix)) ?? null; } catch { return null; }
}
function ensureHelperInstalled(vscodeBin) {
  if (extDirHas(`${HELPER_EXT_ID}-${HELPER_EXT_VERSION}`)) return false;
  if (!fs.existsSync(HELPER_VSIX_PATH)) {
    const b = spawnSync(process.execPath, [path.join(HELPER_EXT_PATH, 'build-vsix.mjs')], { encoding: 'utf8' });
    if (b.status !== 0) { fail(`failed to build helper .vsix: ${b.stderr || b.stdout}`); process.exit(1); }
  }
  say(`    installing local helper extension ${HELPER_EXT_ID}@${HELPER_EXT_VERSION} (scoped to the TruckShield board windows)`);
  const r = spawnSync(vscodeBin, ['--user-data-dir', profileDir(devices[0]), '--install-extension', HELPER_VSIX_PATH, '--force'], { encoding: 'utf8', timeout: 30000 });
  if (r.status !== 0) { fail(`helper extension install failed: ${r.stderr || r.stdout}`); process.exit(1); }
  return true;
}

// Copy the (encrypted) Wokwi license row from the default VS Code profile, once. Same app => same keychain key.
function seedLicense(profile) {
  const dst = path.join(profile, 'User', 'globalStorage', 'state.vscdb');
  const q = (db, sql, ro = true) => spawnSync('sqlite3', [ro ? `file:${db}?mode=ro` : db, sql], { encoding: 'utf8', timeout: 8000 });
  if (fs.existsSync(dst)) {
    const has = q(dst, `select count(*) from ItemTable where key='${LICENSE_KEY}';`);
    if (has.status === 0 && has.stdout.trim() === '1') return 'present';
  }
  if (!fs.existsSync(DEFAULT_STATE_DB)) return 'no-default-profile';
  const src = q(DEFAULT_STATE_DB, `select count(*) from ItemTable where key='${LICENSE_KEY}';`);
  if (src.status !== 0) return 'sqlite3-unavailable';
  if (src.stdout.trim() !== '1') return 'no-license-in-default-profile';
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  const r = q(dst, `CREATE TABLE IF NOT EXISTS ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB);
ATTACH DATABASE 'file:${DEFAULT_STATE_DB}?mode=ro' AS src;
INSERT OR REPLACE INTO ItemTable SELECT key, value FROM src.ItemTable WHERE key='${LICENSE_KEY}';
DETACH src;`, false);
  return r.status === 0 ? 'copied' : `copy-failed: ${r.stderr.trim()}`;
}

function boardState(id) {
  const st = readJsonSafe(path.join(BOARD_DIR, `${id}.json`));
  if (!st) return { alive: false, state: 'not-open' };
  const procAlive = pidAlive(st.pid);
  const alive = procAlive && Date.now() - Number(st.updatedAt || 0) < 12000;
  // process alive but heartbeat frozen: the window's extension host (which also runs the Wokwi gateway) hangs
  return { ...st, alive, hung: procAlive && !alive, state: alive ? st.state || 'loaded' : procAlive ? 'exthost-hung' : 'window-closed' };
}
function inDedicatedInstance(pid) {
  let p = pid;
  for (let i = 0; i < 4 && p > 1; i++) {
    const r = spawnSync('ps', ['-o', 'ppid=,command=', '-p', String(p)], { encoding: 'utf8' });
    const m = (r.stdout || '').trim().match(/^(\d+)\s+(.*)$/);
    if (!m) return false;
    if (m[2].includes(`--user-data-dir ${BASE_DIR}/`) || m[2].includes(`--user-data-dir=${BASE_DIR}/`)) return true;
    p = Number(m[1]);
  }
  return false;
}
// Observed once after a broker restart: the Wokwi gateway (vendor WASM) spun at 100% CPU in one window's
// extension host and that board never reconnected. Supported recovery without touching the vendor code:
// end that extension host; VS Code restarts it, the helper re-activates and starts the simulator again.
// Only ever applied to a process verified to belong to the dedicated TruckShield board instance.
function recoverHungExtHost(id, st) {
  if (!st.hung || !inDedicatedInstance(st.pid)) return false;
  writeTrigger(id, 'recover-hung-exthost');
  try { process.kill(st.pid, 'SIGKILL'); } catch { return false; }
  return true;
}
function writeTrigger(id, reason) {
  const nonce = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  writeJsonAtomic(path.join(TRIGGERS_DIR, `${id}.json`), { deviceId: id, nonce, action: 'start', reason, requestedAt: Date.now() });
  return nonce;
}
function openBoardWindow(vscodeBin, b) {
  // No -n: if this folder is already open in the dedicated instance, VS Code focuses it instead of duplicating.
  const child = spawn(vscodeBin, ['--user-data-dir', profileDir(b.id), ...CHROMIUM_FLAGS, b.folder], { cwd: ROOT, detached: true, stdio: 'ignore' });
  child.unref();
}
// Quit (gracefully, SIGTERM -> VS Code's normal shutdown) a board instance from the retired single-instance
// layout. Only main processes whose --user-data-dir is exactly a retired TruckShield profile are touched.
async function retireOldInstances() {
  const r = spawnSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' });
  const pids = (r.stdout || '').split('\n').map((l) => l.trim().match(/^(\d+)\s+(.*)$/)).filter(Boolean)
    .filter((m) => /\/MacOS\/(Code|Electron)\s/.test(m[2] + ' ') && !/\s--type=/.test(m[2]) && RETIRED_PROFILE_DIRS.some((d) => new RegExp(`--user-data-dir[ =]${d.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s|$)`).test(m[2])))
    .map((m) => Number(m[1]));
  for (const p of pids) {
    say(`    retiring the previous shared board VS Code instance (pid ${p}); boards now run one instance each`);
    try { process.kill(p, 'SIGTERM'); } catch { /* gone */ }
  }
  for (let i = 0; i < 40 && pids.some(pidAlive); i++) await sleep(250);
}

function countNativeTsdevice() {
  const r = spawnSync('pgrep', ['-f', path.join(ROOT, 'firmware', 'host', 'build', 'tsdevice')], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.split('\n').filter((s) => s.trim()).length : 0;
}
// Board windows left open in the user's NORMAL VS Code instance (older launcher). Dormant now (their helper
// no longer receives triggers) and refused by the broker if their simulator ever reconnects.
function legacyBoardWindows(vscodeBin) {
  const r = spawnSync(vscodeBin, ['--status'], { encoding: 'utf8', timeout: 8000 });
  if (r.status !== 0) return [];
  return Object.values(BOARD_MAP).filter((b) => new RegExp(`window \\[\\d+\\] \\(.*— ${b.folderName}\\)`).test(r.stdout)).map((b) => b.folderName);
}

// since: for a board we (re)started, only an MQTT session opened after the start request counts
function liveInfo(d, clients, since = 0) {
  const conns = (clients?.wokwi?.[d?.id] ?? []).filter((c) => Number(c.connectedAt || 0) >= since);
  return {
    hello: !!d?.hello,
    roundtrip: !!d?.roundtrip,
    fresh: !!d?.fresh,
    stale: !!d?.stale,
    rtt: d?.rttMs,
    acks: d?.ackCount ?? 0,
    pongs: d?.pongCount ?? 0,
    conns,
    registered: conns.some((c) => c.registered),
    live: !!(d && d.backend === 'wokwi-live' && d.hello && d.roundtrip && d.fresh && conns.length > 0),
  };
}

async function main() {
  for (const id of devices) if (!BOARD_MAP[id]) { fail(`unknown Wokwi board ID: ${id}`); process.exit(2); }
  const vscodeBin = findVsCodeBin();
  if (!vscodeBin) { fail('VS Code CLI not found. Install Visual Studio Code or set TS_VSCODE_BIN.'); process.exit(1); }
  if (!extDirHas('wokwi.wokwi-vscode-')) { fail('Official Wokwi VS Code extension (wokwi.wokwi-vscode) is not installed. Install it from the VS Code Marketplace.'); process.exit(1); }
  for (const id of devices) {
    const bin = path.join(ROOT, 'firmware', 'esp32', '.pio', 'build', BOARD_MAP[id].fwEnv, 'firmware.bin');
    if (!fs.existsSync(bin)) { fail(`missing compiled firmware for ${id}: ${bin} (run scripts/wokwi.sh build)`); process.exit(1); }
  }

  // retire the previous launcher's trigger channel so dormant legacy helpers never act again
  for (const d of LEGACY_DIRS) fs.rmSync(d, { recursive: true, force: true });
  await retireOldInstances();
  const boards = {};
  for (const id of devices) {
    fs.mkdirSync(profileDir(id), { recursive: true });
    boards[id] = { userDataDir: fs.realpathSync(profileDir(id)) };
    const lic = seedLicense(profileDir(id));
    if (lic === 'copied') say(`    ${id}: Wokwi license linked into its board VS Code profile (${profileDir(id)})`);
    else if (lic !== 'present') warn(`    ${id}: Wokwi license not linked automatically (${lic}); if its window asks, run "Wokwi: Request a New License" there once.`);
  }
  writeJsonAtomic(INSTANCE_FILE, { baseDir: fs.realpathSync(BASE_DIR), boards, chromiumFlags: CHROMIUM_FLAGS, writtenAt: Date.now() });
  if (ensureHelperInstalled(vscodeBin)) await sleep(1500);

  let state0 = await fetchJson(`${engineUrl}/api/state`);
  let clients0 = await fetchJson(`${brokerHttpUrl}/clients`);
  if (!state0) { fail(`scenario engine not reachable at ${engineUrl}/api/state`); process.exit(1); }
  // Boards whose window is already running usually rejoin by themselves (e.g. after a simulator-stack restart):
  // give them a short grace period before restarting their simulator.
  if (!forceRestart) {
    const graceEnd = Date.now() + 20000;
    const waiting = () => devices.filter((id) => boardState(id).alive && !liveInfo((state0.devices || []).find((d) => d.id === id), clients0).live);
    if (waiting().length) say(`    ${waiting().join(', ')}: board window already running -> waiting up to 20s for it to rejoin before restarting it`);
    while (waiting().length && Date.now() < graceEnd) {
      await sleep(1000);
      state0 = (await fetchJson(`${engineUrl}/api/state`)) || state0;
      clients0 = (await fetchJson(`${brokerHttpUrl}/clients`)) || clients0;
    }
  }
  const devMap0 = new Map((state0.devices || []).map((d) => [d.id, d]));
  for (const id of devices) {
    const d = devMap0.get(id);
    if (!d || d.backend !== 'wokwi-live') { fail(`engine is NOT expecting live Wokwi for ${id} (backend=${d?.backend ?? 'missing'})`); process.exit(1); }
  }
  if (countNativeTsdevice() > 0) { fail('native tsdevice process(es) running in live Wokwi mode'); process.exit(1); }

  const legacy = legacyBoardWindows(vscodeBin);
  if (legacy.length) say(`    note: ${legacy.length} old board window(s) (${legacy.join(', ')}) are open in your normal VS Code; they are dormant and the broker refuses them. You may close them.`);

  const actions = {};
  const nonces = {};
  const since = {};
  for (const id of devices) {
    const b = BOARD_MAP[id];
    const info = liveInfo(devMap0.get(id), clients0);
    if (!forceRestart && info.live) { actions[id] = 'already-live'; continue; }
    const st = boardState(id);
    nonces[id] = writeTrigger(id, forceRestart ? 'force-restart' : 'launch');
    since[id] = Date.now();
    if (st.alive) {
      actions[id] = 'started-in-open-window';
      say(`    ${id}: board window open (state=${st.state}) -> Wokwi: Start Simulator`);
    } else {
      actions[id] = 'opened-window';
      say(`    ${id}: opening board window (TruckShield VS Code instance, unthrottled) -> Wokwi: Start Simulator`);
      openBoardWindow(vscodeBin, b);
      await sleep(1500);
    }
  }
  const pendingIds = devices.filter((id) => actions[id] !== 'already-live');
  if (pendingIds.length === 0) say(`    all ${devices.length}/${devices.length} live Wokwi boards already answering roundtrips (${devices.join(', ')})`);
  else say(`    waiting for each board to boot, join MQTT and answer a fresh roundtrip (bounded: ${waitSeconds}s)...`);

  const deadline = Date.now() + waitSeconds * 1000;
  const recoveries = {};
  let lastProgress = 0;
  let st = state0;
  let cl = clients0;
  for (;;) {
    st = (await fetchJson(`${engineUrl}/api/state`)) || st;
    cl = (await fetchJson(`${brokerHttpUrl}/clients`)) || cl;
    const dm = new Map((st.devices || []).map((d) => [d.id, d]));
    const rows = devices.map((id) => ({ id, d: dm.get(id), win: boardState(id), ...liveInfo(dm.get(id), cl, since[id] ?? 0) }));
    const liveCount = rows.filter((r) => r.live).length;
    for (const r of rows) {
      if (r.live || !r.win.hung || (recoveries[r.id] ?? 0) >= 2) continue;
      if (recoverHungExtHost(r.id, r.win)) {
        recoveries[r.id] = (recoveries[r.id] ?? 0) + 1;
        warn(`    ${r.id}: board window's extension host was hung (Wokwi gateway stalled) -> restarted it; simulator restarting`);
      }
    }
    if (liveCount === devices.length) {
      if (countNativeTsdevice() > 0) { fail('unexpected native tsdevice process during live verification'); process.exit(1); }
      say(`    all ${devices.length}/${devices.length} live Wokwi boards answering through real firmware (engine status: ${st.status}):`);
      for (const r of rows) {
        say(`      - ${r.id}: LIVE WOKWI rtt=${r.rtt ?? '?'}ms pongs=${r.pongs} acks=${r.acks} mqtt=${r.conns.map((c) => `${c.clientId}@pid${c.pid ?? '?'}`).join(',')} (${actions[r.id]})`);
      }
      process.exit(0);
    }
    const now = Date.now();
    if (now - lastProgress >= 5000) {
      lastProgress = now;
      const s = rows.map((r) => {
        if (r.live) return `${r.id}=LIVE`;
        if (r.win.state === 'awaiting-trust') return `${r.id}=AWAITING_TRUST`;
        if (r.win.hung) return `${r.id}=EXTHOST_HUNG`;
        if (r.win.state === 'error') return `${r.id}=HELPER_ERROR`;
        if (r.conns.length && r.hello && !r.roundtrip) return `${r.id}=HELLO_WAIT_ROUNDTRIP`;
        if (r.conns.length && r.stale) return `${r.id}=MQTT_UP_STALE`;
        if (r.conns.length) return `${r.id}=MQTT_UP_WAIT_HELLO`;
        if (r.win.alive) return `${r.id}=SIM_STARTING(${r.win.state})`;
        return `${r.id}=WINDOW_OPENING`;
      }).join(' | ');
      say(`    [${liveCount}/${devices.length} live, ${Math.max(0, Math.ceil((deadline - now) / 1000))}s left] ${s}`);
    }
    if (now >= deadline) {
      fail(`timed out after ${waitSeconds}s: ${liveCount}/${devices.length} boards answering (NO native firmware fallback applied).`);
      for (const r of rows) {
        const f = BOARD_MAP[r.id].folderName;
        if (r.live) { say(`      OK      ${r.id}: live (rtt ${r.rtt ?? '?'} ms)`); continue; }
        warn(`      MISSING ${r.id} (wokwi/${f}): window=${r.win.state}, mqtt=${r.conns.length}, hello=${r.hello}, roundtrip=${r.roundtrip}, fresh=${r.fresh}, stale=${r.stale}${r.win.error ? `, error=${r.win.error}` : ''}`);
        if (r.win.state === 'awaiting-trust') warn(`              ACTION: in the VS Code window "${f}", click "Yes, I trust the authors"; the simulator then starts automatically.`);
        else if (r.win.state === 'error') warn(`              ACTION: fix the Wokwi error shown in window "${f}" (${r.win.error}), then re-run ./launch.`);
        else if (!r.win.alive) warn(`              ACTION: the board window did not open; re-run ./launch (check ${RUN_DIR}/wokwi-instance.json and that VS Code can start).`);
        else if (!r.conns.length) warn(`              ACTION: the simulator in window "${f}" has not reached MQTT 127.0.0.1:1883. Look in that window for a Wokwi license prompt or a stopped simulator (green Play button).`);
        else warn(`              ACTION: board connected but not answering; re-run ./launch --force-restart.`);
      }
      process.exit(1);
    }
    await sleep(1000);
  }
}

main().catch((e) => { fail(e instanceof Error ? e.stack || e.message : String(e)); process.exit(1); });
