#!/usr/bin/env node
// Static validation of the three Wokwi projects against the shared ESP32 firmware. No account needed.
//   node scripts/validate-wokwi.mjs
// Checks per project: JSON shape, unique part ids, every connection endpoint names an existing part and
// a real pin of that part type, the firmware's #define PIN_* lands on the intended part pin (traced
// through series resistors), nets are sane (no GPIO tied straight to a supply rail, no two GPIOs
// sharing a net, input-only GPIO34-39 used only as inputs), the RGB LED polarity matches the firmware
// (common cathode, active-high PWM), and wokwi.toml points at the PlatformIO env built for that role.
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = process.env.TS_ROOT ? resolve(process.env.TS_ROOT) : resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FW = join(ROOT, 'firmware/esp32/src/main.cpp');
const INI = join(ROOT, 'firmware/esp32/platformio.ini');

// pin names of the Wokwi part types used here (from the Wokwi part reference)
const ESP_PINS = ['TX', 'RX', '3V3', '5V', 'VN', 'VP', 'EN', 'CLK', 'CMD', 'D0', 'D1', 'D2', 'D3', 'GND.1', 'GND.2', 'GND.3', 'GND.4',
  ...[0, 2, 4, 5, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 23, 25, 26, 27, 32, 33, 34, 35].map(String)];
const PART_PINS = {
  'board-esp32-devkit-c-v4': ESP_PINS,
  'board-ssd1306': ['GND', 'VCC', 'SCL', 'SDA', 'DATA', 'CLK', 'DC', 'RST', 'CS'],
  'wokwi-led-ring': ['GND', 'VCC', 'DIN', 'DOUT'],
  'wokwi-photoresistor-sensor': ['VCC', 'GND', 'DO', 'AO'],
  'wokwi-pushbutton': ['1.l', '2.l', '1.r', '2.r'],
  'wokwi-slide-switch': ['1', '2', '3'],
  'wokwi-rgb-led': ['R', 'G', 'B', 'COM'],
  'wokwi-resistor': ['1', '2'],
  'wokwi-buzzer': ['1', '2'],
};
const RAIL = (ep) => /^esp:(GND(\.\d)?|3V3|5V)$/.test(ep);
const INPUT_ONLY = new Set(['34', '35', '36', '39']);

// firmware pin map
const src = readFileSync(FW, 'utf8');
const PIN = Object.fromEntries([...src.matchAll(/#define (PIN_\w+) (\d+)/g)].map((m) => [m[1], m[2]]));
const ini = readFileSync(INI, 'utf8');

// role -> what each firmware pin must reach (end part:pin, optionally through a resistor) and its direction
const EXPECT = {
  truck: [
    ['PIN_SDA', 'oled:SDA', 'io'], ['PIN_SCL', 'oled:SCL', 'out'], ['PIN_STROBE', 'strobe:DIN', 'out'],
    ['PIN_LDR', 'ldr:AO', 'in'], ['PIN_BTN', 'btn:1.l', 'in'], ['PIN_NET', 'net:2', 'in'],
  ],
  receiver: [
    ['PIN_SDA', 'oled:SDA', 'io'], ['PIN_SCL', 'oled:SCL', 'out'], ['PIN_R', 'rgb:R', 'out'], ['PIN_G', 'rgb:G', 'out'],
    ['PIN_B', 'rgb:B', 'out'], ['PIN_BUZZ', 'buzz:2', 'out'], ['PIN_NET', 'net:2', 'in'],
  ],
};
// endpoints that must sit on a rail (other side of switches, supplies).
// net:1 -> 3V3, net:3 -> GND so default left switch position boots HIGH (NETWORK ON; scenario coverage model governs cellular).
const RAILS = {
  truck: [['oled:GND', 'GND'], ['oled:VCC', '3V3'], ['strobe:GND', 'GND'], ['strobe:VCC', '5V'], ['ldr:GND', 'GND'], ['ldr:VCC', '3V3'], ['btn:2.l', 'GND'], ['net:1', '3V3'], ['net:3', 'GND']],
  receiver: [['oled:GND', 'GND'], ['oled:VCC', '3V3'], ['rgb:COM', 'GND'], ['buzz:1', 'GND'], ['net:1', '3V3'], ['net:3', 'GND']],
};
const PROJECTS = [
  { dir: 'wokwi/truck-unit', role: 'truck', env: 'wokwi-truck', id: 'TRUCK-01' },
  { dir: 'wokwi/car-receiver-a', role: 'receiver', env: 'wokwi-car-a', id: 'CAR-A' },
  { dir: 'wokwi/car-receiver-b', role: 'receiver', env: 'wokwi-car-b', id: 'CAR-B' },
];

let fails = 0, passes = 0;
const ok = (proj, name, cond, detail = '') => { cond ? passes++ : fails++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${proj.padEnd(20)} ${name}${detail ? ' · ' + detail : ''}`); };

for (const P of PROJECTS) {
  const d = JSON.parse(readFileSync(join(ROOT, P.dir, 'diagram.json'), 'utf8'));
  const parts = new Map(d.parts.map((p) => [p.id, p]));
  ok(P.dir, 'part ids unique', parts.size === d.parts.length);
  ok(P.dir, 'one ESP32 DevKitC v4 as "esp"', parts.get('esp')?.type === 'board-esp32-devkit-c-v4');
  const badEp = [];
  for (const c of d.connections) for (const ep of c.slice(0, 2)) {
    if (ep.startsWith('$serialMonitor:')) continue;
    const [id, pin] = [ep.slice(0, ep.indexOf(':')), ep.slice(ep.indexOf(':') + 1)];
    const part = parts.get(id);
    if (!part) badEp.push(`${ep} (no part)`);
    else if (!PART_PINS[part.type]) badEp.push(`${ep} (unknown type ${part.type})`);
    else if (!PART_PINS[part.type].includes(pin)) badEp.push(`${ep} (no such pin)`);
  }
  ok(P.dir, 'every connection endpoint is a real part pin', badEp.length === 0, badEp.join(', '));

  // nets (union-find), resistors kept as separate nets so we can trace through them
  const parent = new Map();
  const f = (x) => { if (!parent.has(x)) parent.set(x, x); while (parent.get(x) !== x) x = parent.get(x); return x; };
  const u = (a, b) => parent.set(f(a), f(b));
  for (const c of d.connections) if (!c[0].startsWith('$') && !c[1].startsWith('$')) u(c[0], c[1]);
  const netOf = (ep) => [...parent.keys()].filter((k) => f(k) === f(ep));
  const railName = (ep) => { const n = netOf(ep); const r = n.find(RAIL); return r ? r.replace(/^esp:/, '').replace(/\.\d$/, '') : null; };

  for (const [def, target, dir] of EXPECT[P.role]) {
    const gpio = PIN[def];
    const ep = `esp:${gpio}`;
    let net = netOf(ep);
    // trace through one series resistor if present
    const res = net.find((e) => parts.get(e.split(':')[0])?.type === 'wokwi-resistor' && e !== ep);
    let via = '';
    if (res && !net.includes(target)) {
      const [rid, rp] = res.split(':');
      via = ` via ${rid} ${parts.get(rid).attrs?.value ?? '?'} Ω`;
      net = netOf(`${rid}:${rp === '1' ? '2' : '1'}`);
    }
    ok(P.dir, `${def}=GPIO${gpio} -> ${target}`, net.includes(target), via.trim() || (net.length ? net.filter((e) => e !== ep).join(',') : 'unconnected'));
    if (INPUT_ONLY.has(gpio)) ok(P.dir, `GPIO${gpio} is input-only and used as input`, dir === 'in');
    ok(P.dir, `GPIO${gpio} not tied to a supply rail`, !netOf(ep).some(RAIL));
  }
  // no two GPIOs share a net
  const gpioNets = new Map();
  for (const k of parent.keys()) if (/^esp:\d+$/.test(k)) { const r = f(k); gpioNets.set(r, [...(gpioNets.get(r) ?? []), k]); }
  const shared = [...gpioNets.values()].filter((v) => v.length > 1);
  ok(P.dir, 'no two GPIOs on one net', shared.length === 0, shared.map((s) => s.join('+')).join(' '));
  for (const [ep, rail] of RAILS[P.role]) ok(P.dir, `${ep} on ${rail}`, railName(ep) === rail, String(railName(ep)));
  if (P.role === 'receiver') ok(P.dir, 'RGB LED common cathode (firmware drives active-high)', parts.get('rgb')?.attrs?.common === 'cathode');
  if (P.role === 'truck') ok(P.dir, 'strobe ring has 16 pixels (firmware Adafruit_NeoPixel ring(16, ...))', parts.get('strobe')?.attrs?.pixels === '16' && /ring\(16, PIN_STROBE/.test(src));
  if (P.role === 'truck') ok(P.dir, 'button uses INPUT_PULLUP and switches to GND', /pinMode\(PIN_BTN, INPUT_PULLUP\)/.test(src) && railName('btn:2.l') === 'GND');
  ok(P.dir, 'OLED I2C address 0x3c matches firmware', parts.get('oled')?.attrs?.i2cAddress === '0x3c' && /0x3[cC]/.test(src));

  // wokwi.toml -> the env built for this role and id
  const toml = readFileSync(join(ROOT, P.dir, 'wokwi.toml'), 'utf8');
  const fw = toml.match(/firmware\s*=\s*'([^']+)'/)?.[1];
  const elf = toml.match(/elf\s*=\s*'([^']+)'/)?.[1];
  ok(P.dir, `wokwi.toml targets env ${P.env}`, fw?.includes(`/build/${P.env}/firmware.bin`) && elf?.includes(`/build/${P.env}/firmware.elf`));
  const envBlock = ini.split(/\n(?=\[env:)/).find((b) => b.startsWith(`[env:${P.env}]`)) ?? '';
  ok(P.dir, `env ${P.env} builds role ${P.role} as ${P.id}`, envBlock.includes(`TS_ROLE_TRUCK=${P.role === 'truck' ? 1 : 0}`) && envBlock.includes(`TS_DEVICE_ID=\\"${P.id}\\"`));
  const built = fw && existsSync(resolve(ROOT, P.dir, fw)) && existsSync(resolve(ROOT, P.dir, elf));
  ok(P.dir, 'firmware.bin + .elf present (pio run done)', built, built ? '' : 'run: cd firmware/esp32 && pio run');
  ok(P.dir, 'wokwi.toml omits invalid [wokwi] gateway=true key (VS Code bundles Private IoT Gateway)', !/^\s*gateway\s*=\s*true/m.test(toml));
  ok(P.dir, 'firmware defaults to host.wokwi.internal for Private IoT Gateway', src.includes('"host.wokwi.internal"'));
}
console.log(`\nwokwi validation: ${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
