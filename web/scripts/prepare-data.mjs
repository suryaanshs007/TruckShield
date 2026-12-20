// Copies the generated NH48 data (OpenStreetMap, ODbL) into public/ so every page can fetch it offline.
import fs from 'node:fs';
import path from 'node:path';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
const out = path.join(root, 'web', 'public', 'data');
fs.mkdirSync(out, { recursive: true });
for (const f of ['route.json', 'context.geojson']) fs.copyFileSync(path.join(root, 'data', 'nh48', f), path.join(out, f));
console.log('data copied to', out);
