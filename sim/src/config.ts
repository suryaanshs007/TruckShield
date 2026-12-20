import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const env = process.env;
const live = (env.TS_LIVE ?? '').split(',').map((s) => s.trim()).filter(Boolean);
export const CFG = {
  mqttUrl: env.MQTT_URL ?? 'mqtt://127.0.0.1:1883',
  mqttPort: Number(env.MQTT_PORT ?? 1883),
  mqttWsPort: Number(env.MQTT_WS_PORT ?? 9001),
  enginePort: Number(env.ENGINE_PORT ?? 8790),
  serverUrl: env.SERVER_URL ?? 'http://127.0.0.1:8080',
  runsDir: env.RUNS_DIR ?? path.join(ROOT, 'runs'),
  fwBin: env.TS_FW_BIN ?? path.join(ROOT, 'firmware', 'host', 'build', 'tsdevice'),
  routeJson: path.join(ROOT, 'data', 'nh48', 'route.json'),
  /** Devices provided by live Wokwi boards; never replaced by local firmware unless the operator says so. */
  live,
  tickMs: 100,
  ackTimeoutMs: Number(env.ACK_TIMEOUT_MS ?? (live.length > 0 ? 8000 : 2500)),
  autoplay: env.TS_AUTOPLAY !== '0',
  speed: Number(env.TS_SPEED ?? 1),
  scenario: env.TS_SCENARIO ?? 'relay-main',
};
