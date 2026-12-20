// End-to-end check of "Mute all sounds" across the whole stack (needs scripts/start.sh running).
//   node scripts/e2e-mute.mjs [--base http://127.0.0.1:5199] [--engine http://127.0.0.1:8790] [--mqtt ws://127.0.0.1:9001]
// Verifies: toggle in the dashboard -> phone page (other tab) shows SOUND MUTED; sounds already playing are
// cut; muted requests are dropped and nothing plays on unmute; engine + retained sim/mute + every firmware
// instance (obs/<id>/mute) follow; state survives reload, engine reset and a fresh browser profile; with
// sound muted the warning logic still runs (Car B gets the relayed alert, LED + buzzer io still reported).
// Leaves the engine UNMUTED and the hero scenario reset (paused) at the end.
import { chromium } from 'playwright';
import mqtt from 'mqtt';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const BASE = opt('base', 'http://127.0.0.1:5199');
const ENGINE = opt('engine', 'http://127.0.0.1:8790');
const MQTT = opt('mqtt', 'ws://127.0.0.1:9001');

const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' · ' + detail : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const state = () => fetch(`${ENGINE}/api/state`).then((r) => r.json());
const control = (b) => fetch(`${ENGINE}/api/control`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
async function until(fn, ms = 5000, step = 100) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(step); } return null; }

// ---- bus observer
const bus = mqtt.connect(MQTT, { clientId: `e2e-mute-${Date.now()}` });
await new Promise((res, rej) => { bus.once('connect', res); bus.once('error', rej); });
const seen = [];
bus.on('message', (topic, buf) => { try { seen.push({ topic, p: JSON.parse(buf.toString()), at: Date.now() }); } catch { /* */ } });
await new Promise((r) => bus.subscribe(['sim/mute', 'obs/+/mute', 'io/CAR-B', 'bridge/CAR-B'], r));
const since = (t, pred) => seen.filter((m) => m.at >= t && pred(m));

// start from a known state: engine unmuted, hero scenario ready
await control({ action: 'mute', muted: false });
await control({ action: 'reset', scenario: 'relay-main', seed: 48, autoplay: false });
await sleep(1500);
const devices = ['TRUCK-01', 'CAR-A', 'CAR-B'];

const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const errors = [];
const watch = (p, n) => { p.on('pageerror', (e) => errors.push(`${n}: ${e.message}`)); };
const dash = await ctx.newPage(); watch(dash, 'dashboard');
await dash.goto(`${BASE}/`, { waitUntil: 'load' });
await dash.evaluate(() => localStorage.removeItem('ts-muted'));
await dash.reload({ waitUntil: 'load' });
const phone = await ctx.newPage(); watch(phone, 'phone');
await phone.goto(`${BASE}/phone.html?rx=CAR-B`, { waitUntil: 'load' });
const toggle = (p) => p.locator('[data-testid="mute-toggle"]').first();
await toggle(dash).waitFor({ timeout: 15000 });
await toggle(phone).waitFor({ timeout: 15000 });
check('toggle visible on dashboard and phone', true, `labels "${(await toggle(dash).innerText()).trim()}" / "${(await toggle(phone).innerText()).trim()}"`);

// unlock audio with a real gesture, start a long buzzer so there is something to cut
await dash.mouse.click(5, 300);
const before = await dash.evaluate(() => { const a = window.__audio; a.play('buzzer', { ms: 3000, hz: 2700 }); a.play('chime'); return { active: a.activeCount(), unlocked: a.unlocked }; });
check('sound plays before mute (gate open)', before.unlocked && before.active >= 2, `active voices ${before.active}`);

// ---- mute from the dashboard
const tMute = Date.now();
await toggle(dash).click();
const dashAfter = await dash.evaluate(() => ({ muted: window.__audio.muted, active: window.__audio.activeCount(), cut: window.__audio.stats.cut }));
check('mute cuts sounds already playing immediately', dashAfter.muted && dashAfter.active === 0 && dashAfter.cut >= 2, JSON.stringify(dashAfter));
check('dashboard shows muted state', (await toggle(dash).getAttribute('aria-pressed')) === 'true' && /MUTED/i.test(await toggle(dash).innerText()), (await toggle(dash).innerText()).trim());
const phoneMuted = await until(async () => (await toggle(phone).getAttribute('aria-pressed')) === 'true', 3000);
check('phone tab follows within 3 s (BroadcastChannel)', phoneMuted, (await toggle(phone).innerText()).trim());
const eng = await until(async () => (await state()).muted === true, 3000);
check('engine state muted', eng);
const retained = await until(() => since(tMute, (m) => m.topic === 'sim/mute' && m.p.muted === true).length > 0, 3000);
check('sim/mute published muted=true', retained);
const devMuted = await until(() => devices.every((d) => since(tMute, (m) => m.topic === `obs/${d}/mute` && m.p.muted === true).length), 5000);
check('every firmware instance acknowledged buzzer mute', devMuted, devices.map((d) => `${d}:${since(tMute, (m) => m.topic === `obs/${d}/mute`).length ? 'ok' : 'none'}`).join(' '));

// ---- muted requests are dropped, nothing plays on unmute
const drop = await phone.evaluate(() => { const a = window.__audio; a.unlock(); const d0 = a.stats.dropped; const r = [a.play('chime'), a.play('buzzer', { ms: 200, hz: 2700 }), a.play('clear-chime')]; return { r, dropped: a.stats.dropped - d0, active: a.activeCount(), played: a.stats.played }; });
check('requests while muted are dropped (not queued)', drop.r.every((x) => x === false) && drop.dropped === 3 && drop.active === 0, JSON.stringify(drop));

// ---- persistence: reload, engine reset, fresh profile
await phone.reload({ waitUntil: 'load' });
await toggle(phone).waitFor();
check('muted survives page reload', (await toggle(phone).getAttribute('aria-pressed')) === 'true');
await control({ action: 'reset', scenario: 'relay-main', seed: 48, autoplay: false });
await sleep(1500);
check('muted survives engine reset', (await state()).muted === true);
const ctx2 = await browser.newContext();
const fresh = await ctx2.newPage(); watch(fresh, 'fresh-profile');
await fresh.goto(`${BASE}/patrol.html`, { waitUntil: 'load' });
const freshMuted = await until(async () => (await toggle(fresh).getAttribute('aria-pressed')) === 'true', 6000);
check('fresh browser profile adopts muted from engine (view switch / other device)', freshMuted);
const late = mqtt.connect(MQTT, { clientId: `e2e-mute-late-${Date.now()}` });
const lateMsg = await new Promise((res) => { late.on('connect', () => late.subscribe('sim/mute')); late.on('message', (_t, b) => res(JSON.parse(b.toString()))); setTimeout(() => res(null), 3000); });
late.end(true);
check('sim/mute retained for late joiners (Wokwi boards, new tabs)', lateMsg?.muted === true);

// ---- warnings keep working while muted: run the relay scenario fast and watch Car B
const tRun = Date.now();
await control({ action: 'speed', value: 0 });
await control({ action: 'play' });
const warned = await until(() => since(tRun, (m) => m.topic === 'bridge/CAR-B' && m.p.type === 'alert').length > 0, 90000, 250);
const beeps = await until(() => since(tRun, (m) => m.topic === 'io/CAR-B' && m.p.beep).length > 0, 20000, 250);
const beepMsg = since(tRun, (m) => m.topic === 'io/CAR-B' && m.p.beep)[0];
const led = since(tRun, (m) => m.topic === 'io/CAR-B' && Array.isArray(m.p.led) && m.p.led.some((x) => x > 0)).length;
check('relay + alert logic active while muted (Car B bridge alert)', warned, warned ? JSON.stringify(since(tRun, (m) => m.topic === 'bridge/CAR-B' && m.p.type === 'alert')[0].p).slice(0, 160) : 'no alert');
check('buzzer pattern still decided and reported, flagged muted', beeps && beepMsg?.p.beep.muted === true, beepMsg ? JSON.stringify(beepMsg.p.beep) : 'none');
check('visual LED warning still driven', led > 0, `${led} lit LED io messages`);
await control({ action: 'pause' });

// ---- unmute with keyboard M on the patrol page (fresh profile)
const tUn = Date.now();
await fresh.keyboard.press('m');
const un = await until(async () => (await state()).muted === false, 4000);
check('keyboard M unmutes (patrol page) and engine follows', un);
const devUn = await until(() => devices.every((d) => since(tUn, (m) => m.topic === `obs/${d}/mute` && m.p.muted === false).length), 5000);
check('every firmware instance acknowledged unmute', devUn);
const dashUn = await until(async () => (await toggle(dash).getAttribute('aria-pressed')) === 'false', 5000);
check('dashboard in the other profile follows via engine (sim/mute over MQTT)', dashUn);
const q = await dash.evaluate(async () => { const a = window.__audio; await new Promise((r) => setTimeout(r, 400)); return { active: a.activeCount(), muted: a.muted }; });
check('no queued audio plays on unmute', q.active === 0 && q.muted === false, JSON.stringify(q));

check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));

// leave things as found: unmuted, hero scenario ready at 1x
await control({ action: 'mute', muted: false });
await control({ action: 'speed', value: 1 });
await control({ action: 'reset', scenario: 'relay-main', seed: 48, autoplay: false });
await browser.close();
bus.end(true);
const failed = results.filter((r) => !r.ok);
console.log(`\nmute e2e: ${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
