// Frame-exact capture of the product video.
//   node scripts/capture.mjs [--base http://127.0.0.1:5199] [--run <runId>] [--fps 30] [--from 0] [--to 120]
//                            [--stills 5,25,47] [--out ../media] [--mute] [--keep-frames] [--encode-only]
// Steps: open director.html?capture, call window.__director.renderAt(t) per frame and screenshot it,
// build the soundtrack from the director's cue list (phone alert chimes and the receiver buzzer only;
// there is no narration, TTS or spoken alert anywhere), then encode H.264 + AAC with ffmpeg-static.
// --mute writes a silent audio track (same as the dashboard's 'Mute all sounds' for the recording).
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ffmpegPath from 'ffmpeg-static';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const flag = (k) => args.includes(`--${k}`);
const BASE = opt('base', 'http://127.0.0.1:5199');
const RUN = opt('run', 'relay-main-s48-20261220-172830');
const FPS = Number(opt('fps', '30'));
const FROM = Number(opt('from', '0'));
const TO = Number(opt('to', '120'));
const OUT = resolve(opt('out', '../media'));
const STILLS = opt('stills', '');
const W = 1920, H = 1080;

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
await page.goto(`${BASE}/director.html?capture&run=${encodeURIComponent(RUN)}`, { waitUntil: 'load' });
await page.waitForFunction(() => window.__directorReady === true && !!window.__director, null, { timeout: 60000 });
await page.waitForTimeout(2500); // fonts, map style, patrol map
// warm every segment once so map tiles/geojson and both WebGL scenes are resident
const segs = await page.evaluate(() => window.__director.segments);
for (const s of segs) { await page.evaluate((t) => window.__director.renderAt(t), s.v0 + 0.5); await page.waitForTimeout(700); }

const shoot = async (t, file) => {
  await page.evaluate((x) => window.__director.renderAt(x), t);
  await page.screenshot({ path: file, type: file.endsWith('.png') ? 'png' : 'jpeg', quality: file.endsWith('.png') ? undefined : 92 });
};

if (STILLS) {
  for (const t of STILLS.split(',').map(Number)) {
    const f = join(OUT, `still-${String(t).padStart(5, '0')}.png`);
    // render the two frames before so transitions/scenario state are reached the same way as in the video
    await page.evaluate((x) => window.__director.renderAt(x), Math.max(0, t - 0.5));
    await shoot(t, f);
    console.log('still', t, f);
  }
  console.log(JSON.stringify({ errors: errors.slice(0, 10) }));
  await browser.close();
  process.exit(0);
}

const frames = join(OUT, 'frames');
const n = Math.round((TO - FROM) * FPS);
const t0 = Date.now();
let cues;
if (flag('encode-only')) {
  // reuse frames + cue list from a previous capture (e.g. after changing only the soundtrack)
  await browser.close();
  cues = JSON.parse(readFileSync(join(OUT, 'cues.json'), 'utf8')).cues;
} else {
  rmSync(frames, { recursive: true, force: true });
  mkdirSync(frames, { recursive: true });
  for (let i = 0; i < n; i++) {
    const t = FROM + i / FPS;
    await shoot(t, join(frames, `f${String(i).padStart(5, '0')}.jpg`));
    if (i % 150 === 0) console.log(`frame ${i}/${n} t=${t.toFixed(2)} s · ${((Date.now() - t0) / 1000).toFixed(0)} s elapsed`);
  }
  cues = await page.evaluate(() => window.__director.cues());
  const segInfo = await page.evaluate(() => window.__director.segments);
  await browser.close();
  writeFileSync(join(OUT, 'cues.json'), JSON.stringify({ run: RUN, fps: FPS, from: FROM, to: TO, cues, segments: segInfo }, null, 1));
}

// ------------------------------------------------------------------ soundtrack -------------------------
const ff = (a) => execFileSync(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', ...a], { stdio: 'inherit' });
const aud = join(OUT, 'audio');
rmSync(aud, { recursive: true, force: true });
mkdirSync(aud, { recursive: true });
const inputs = [];
let k = 0;
const ALLOWED = new Set(['chime', 'clear-chime', 'beep']);
const bad = cues.filter((c) => !ALLOWED.has(c.kind));
if (bad.length) throw new Error(`refusing non-tone audio cues (no speech allowed): ${JSON.stringify(bad.slice(0, 3))}`);
const MUTED = flag('mute') || flag('no-audio');
for (const c of MUTED ? [] : cues) {
  if (c.t < FROM || c.t >= TO) continue;
  const at = c.t - FROM;
  let file = '';
  if (c.kind === 'chime' || c.kind === 'clear-chime') {
    file = join(aud, `c${k}.wav`);
    const notes = c.kind === 'chime' ? [880, 660, 880] : [660, 880];
    const expr = notes.map((f, i) => `between(t,${(i * 0.16).toFixed(2)},${(i * 0.16 + 0.15).toFixed(2)})*sin(2*PI*${f}*t)*exp(-12*(t-${(i * 0.16).toFixed(2)}))`).join('+').replace(/,/g, '\\,');
    ff(['-f', 'lavfi', '-i', `aevalsrc=0.35*(${expr}):s=44100:d=${(notes.length * 0.16 + 0.1).toFixed(2)}`, file]);
  } else if (c.kind === 'beep') {
    file = join(aud, `c${k}.wav`);
    const d = Math.max(0.05, (c.ms ?? 150) / 1000);
    ff(['-f', 'lavfi', '-i', `aevalsrc=0.12*sgn(sin(2*PI*${c.hz ?? 2700}*t)):s=44100:d=${d.toFixed(3)}`, file]);
  }
  if (!file) continue;
  inputs.push({ file, at, kind: c.kind });
  k++;
}
const video = join(OUT, `truckshield-demo-${RUN}${MUTED ? '-muted' : ''}.mp4`);
const encArgs = ['-framerate', String(FPS), '-i', join(frames, 'f%05d.jpg')];
if (inputs.length) {
  const filt = [];
  inputs.forEach((inp, i) => {
    encArgs.push('-i', inp.file);
    const gain = 0.9;
    filt.push(`[${i + 1}:a]aresample=44100,aformat=channel_layouts=stereo,volume=${gain},adelay=${Math.round(inp.at * 1000)}|${Math.round(inp.at * 1000)}[a${i}]`);
  });
  filt.push(`${inputs.map((_, i) => `[a${i}]`).join('')}amix=inputs=${inputs.length}:normalize=0:dropout_transition=0,apad,atrim=0:${(TO - FROM).toFixed(3)}[aout]`);
  encArgs.push('-filter_complex', filt.join(';'), '-map', '0:v', '-map', '[aout]', '-c:a', 'aac', '-b:a', '160k');
} else {
  // muted (or no cues in range): keep an explicit silent stereo track so players show a normal file
  encArgs.push('-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo', '-map', '0:v', '-map', '1:a', '-c:a', 'aac', '-b:a', '96k');
}
encArgs.push('-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-t', (TO - FROM).toFixed(3), video);
ff(encArgs);
if (!flag('keep-frames')) rmSync(frames, { recursive: true, force: true });
console.log(JSON.stringify({ video, frames: n, fps: FPS, muted: MUTED, cues: inputs.length, kinds: [...new Set(inputs.map((i) => i.kind))], seconds: ((Date.now() - t0) / 1000).toFixed(0), errors: errors.slice(0, 10) }, null, 1));
