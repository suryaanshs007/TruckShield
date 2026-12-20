// Screenshot helper: node scripts/shot.mjs <url> <out.png> [width] [height] [waitMs] [evalJs]
import { chromium } from 'playwright';
const [url, out, w = '1920', h = '1080', wait = '4000', js] = process.argv.slice(2);
const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: +w, height: +h }, deviceScaleFactor: 1 });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
await page.goto(url, { waitUntil: 'load' });
await page.waitForTimeout(+wait);
if (js) { await page.evaluate(js); await page.waitForTimeout(1500); }
const fps = await page.evaluate(() => new Promise((res) => { let n = 0; const t0 = performance.now(); const f = () => { n++; if (performance.now() - t0 < 2000) requestAnimationFrame(f); else res(n / ((performance.now() - t0) / 1000)); }; requestAnimationFrame(f); }));
await page.screenshot({ path: out });
console.log(JSON.stringify({ out, fps: Math.round(fps), errors: errors.slice(0, 15) }, null, 1));
await browser.close();
