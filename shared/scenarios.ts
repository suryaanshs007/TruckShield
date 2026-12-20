// Scenario definitions. These set the WORLD (where vehicles drive, when the truck driver pulls over,
// where cellular coverage is). They never decide detection, transmission, relay, alert or upload:
// those come from the firmware running on each device and from the radio range model.
import type { Carriageway } from './route';

export type VehicleKind = 'truck' | 'car' | 'bus' | 'two-wheeler' | 'lcv';

export interface DeviceSpec {
  id: string;
  role: 'truck' | 'receiver';
}

export interface ScriptStep {
  /** trigger: time (s) or chainage reached */
  atS?: number;
  atCh?: number;
  action: 'stopAt' | 'resume' | 'button' | 'setTarget';
  ch?: number;           // stop chainage
  lateralM?: number;     // final lateral offset (+ right of travel). Shoulder on NH48 NB ~ -5.2 m
  decel?: number;        // m/s^2
  kmh?: number;
  acc?: number;
}

export interface VehicleSpec {
  id: string;
  label: string;
  kind: VehicleKind;
  cw: Carriageway;
  ch0: number;           // start chainage on its carriageway
  lateralM: number;      // lane centre offset (+ right). Lane 1 (left) = -1.75, lane 2 = +1.75
  kmh: number;           // cruise speed
  device?: DeviceSpec;   // equipped vehicles run firmware
  driver?: 'responsive' | 'scripted';
  script?: ScriptStep[];
}

export interface CellZone { fromNbM: number; toNbM: number; state: 'down' | 'sms' ; label: string }

export interface Scenario {
  id: string;
  title: string;
  purpose: string;
  expect: string[];      // human-readable expectations checked by the analyzer
  durationS: number;
  night: boolean;
  seed: number;
  radio: { rangeM: number; lossPct: number; latencyMs: [number, number]; faults?: FaultSpec };
  cellZones: CellZone[];
  vehicles: VehicleSpec[];
  background: { perLaneSpacingM: number; window: [number, number]; jam?: { headCh: number; fromS: number; untilS: number } };
  focus: { truckId: string; relayId?: string; targetId?: string };
}

export interface FaultSpec {
  duplicatePct?: number;   // deliver a second copy
  reorderPct?: number;     // hold a packet so it arrives after newer ones
  reorderHoldMs?: number;
  delayOnce?: { afterS: number; holdMs: number };  // one packet held past its ttl
  lateProvisional?: { afterS: number; holdMs: number }; // PROVISIONAL frames sent after afterS arrive holdMs late (after the HAZARD revision)
  corruptPct?: number;
}

export const EPOCH_MS = Date.UTC(2026, 11, 20, 16, 10, 0); // 21:40 IST, 20 Dec 2026 (scenario clock origin)

// ---- main geometry ------------------------------------------------------------------------------
// Truck cruises at 54 km/h, brakes at 1.2 m/s^2 and stops on the NB shoulder at chainage 10,800 m
// (a 6 km stretch with no fuel stations or toll in OSM). Its firmware should go PROVISIONAL ~5 s
// after stopping (about t = 45 s). Cars cruise at 80 km/h and are placed so that at t = 45 s
// Car A is ~1.2 km and Car B ~2.4 km behind it. Modeled LoRa range is 1.5 km.
const STOP_CH = 10800;
const T_FIRST_TX = 45;
const CAR_MS = 80 / 3.6;
const truckStart = STOP_CH - (15 * 15) / (2 * 1.2) - 15 * 27.5;   // = 10293.75 m

const truck = (extra: Partial<VehicleSpec> = {}): VehicleSpec => ({
  id: 'TRUCK-01', label: 'Truck · TN-unit', kind: 'truck', cw: 'NB', ch0: truckStart, lateralM: -1.75, kmh: 54,
  device: { id: 'TRUCK-01', role: 'truck' }, driver: 'scripted',
  script: [
    { atCh: STOP_CH - (15 * 15) / (2 * 1.2), action: 'stopAt', ch: STOP_CH, lateralM: -5.2, decel: 1.2 },
    { atS: 228, action: 'resume', kmh: 45, acc: 0.6 },
  ],
  ...extra,
});
const carA = (): VehicleSpec => ({
  id: 'CAR-A', label: 'Car A · relay', kind: 'car', cw: 'NB', ch0: STOP_CH - 1200 - CAR_MS * T_FIRST_TX,
  lateralM: 1.75, kmh: 80, device: { id: 'CAR-A', role: 'receiver' }, driver: 'responsive',
});
const carB = (): VehicleSpec => ({
  id: 'CAR-B', label: 'Car B · target', kind: 'car', cw: 'NB', ch0: STOP_CH - 2400 - CAR_MS * T_FIRST_TX,
  lateralM: 1.75, kmh: 80, device: { id: 'CAR-B', role: 'receiver' }, driver: 'responsive',
});

// Synthetic cellular dead zone (all devices): NB chainage 3.0 - 11.6 km. Labelled SYNTHETIC in UI.
const deadZone: CellZone[] = [{ fromNbM: 3000, toNbM: 11600, state: 'down', label: 'Synthetic dead zone (modelled, not measured)' }];
const baseRadio = { rangeM: 1500, lossPct: 0, latencyMs: [50, 200] as [number, number] };
const bg = { perLaneSpacingM: 260, window: [6000, 15000] as [number, number] };

export const SCENARIOS: Scenario[] = [
  {
    id: 'relay-main',
    title: 'Dead-zone stop, relay via Car A',
    purpose: 'Key proof: all cellular links down; truck stops on the shoulder at night; Car A relays to Car B beyond direct range; A\'s paired phone uploads later.',
    expect: [
      'Truck firmware goes PROVISIONAL then HAZARD without network',
      'Car B first hears the hazard via Car A (hop 1) while > 1.5 km from the truck',
      'Patrol sees nothing until a paired phone regains service; then exactly one incident',
      'Clearance broadcast after the truck leaves',
    ],
    durationS: 300, night: true, seed: 48, radio: { ...baseRadio }, cellZones: deadZone,
    vehicles: [truck(), carA(), carB()], background: bg, focus: { truckId: 'TRUCK-01', relayId: 'CAR-A', targetId: 'CAR-B' },
  },
  {
    id: 'no-relay',
    title: 'Negative control: no Car A',
    purpose: 'Same geometry without the relay vehicle. B must not hear the hazard while outside the 1.5 km range; route cache must not invent a fresh warning.',
    expect: ['Car B receives nothing while > 1.5 km away', 'First receipt is direct (hop 0) inside range', 'No patrol incident while all links are down'],
    durationS: 200, night: true, seed: 48, radio: { ...baseRadio }, cellZones: deadZone,
    vehicles: [truck(), carB()], background: bg, focus: { truckId: 'TRUCK-01', targetId: 'CAR-B' },
  },
  {
    id: 'opposite',
    title: 'Negative control: truck on the opposite carriageway',
    purpose: 'Truck stops on the SB shoulder level with the NB incident point. NB drivers must not be warned.',
    expect: ['No alert on Car A or Car B', 'Packets are heard and logged as different carriageway'],
    durationS: 160, night: true, seed: 48, radio: { ...baseRadio }, cellZones: deadZone,
    vehicles: [
      { ...truck(), cw: 'SB', ch0: 26440 - STOP_CH - 520, script: [
        { atCh: 26440 - STOP_CH - 93.75, action: 'stopAt', ch: 26440 - STOP_CH, lateralM: -5.2, decel: 1.2 }] },
      carA(), carB()],
    background: bg, focus: { truckId: 'TRUCK-01', relayId: 'CAR-A', targetId: 'CAR-B' },
  },
  {
    id: 'safe-stop',
    title: 'Negative control: stop at a fuel station',
    purpose: 'Truck pulls into the Bharat Petroleum forecourt (OSM) at NB 5.4 km. Expect SAFE_STOP, no strobe, no broadcast, one safe-stop event.',
    expect: ['SAFE_STOP state', 'No radio broadcast', 'Exactly one safe-stop cloud event; no patrol alert'],
    durationS: 90, night: true, seed: 7, radio: { ...baseRadio }, cellZones: [],
    vehicles: [
      { ...truck(), ch0: 5000, kmh: 40, script: [{ atCh: 5417 - 52, action: 'stopAt', ch: 5417, lateralM: -40, decel: 1.2 }] },
      { ...carB(), ch0: 3800 },
    ],
    background: { perLaneSpacingM: 300, window: [3000, 9000] }, focus: { truckId: 'TRUCK-01', targetId: 'CAR-B' },
  },
  {
    id: 'jam',
    title: 'Queue vs breakdown inside a queue',
    purpose: 'Four equipped trucks stop in an ordinary queue (QUEUE caution, not HAZARD). TRUCK-03 has a genuine breakdown: driver presses the button. Queue dissolves; TRUCK-03 stays.',
    expect: ['Queue trucks classify QUEUE', 'TRUCK-03 HAZARD with manual flag', 'Server flags possible JAM but keeps manual breakdown'],
    durationS: 220, night: true, seed: 11, radio: { ...baseRadio }, cellZones: [],
    vehicles: [
      ...[0, 1, 2, 3].map((i): VehicleSpec => ({
        id: `TRUCK-0${i + 1}`, label: `Truck ${i + 1}`, kind: 'truck', cw: 'NB', ch0: STOP_CH - 500 - i * 24, lateralM: -1.75,
        kmh: 40, device: { id: `TRUCK-0${i + 1}`, role: 'truck' }, driver: 'scripted',
        script: [
          { atCh: STOP_CH - i * 24 - 60, action: 'stopAt', ch: STOP_CH - i * 24, lateralM: -1.75, decel: 1.3 },
          ...(i === 2 ? [{ atS: 70, action: 'button' as const }] : [{ atS: 150 + i * 3, action: 'resume' as const, kmh: 40, acc: 0.7 }]),
        ],
      })),
      { ...carB(), ch0: STOP_CH - 3000 },
    ],
    background: { ...bg, jam: { headCh: STOP_CH + 8, fromS: 0, untilS: 150 } }, focus: { truckId: 'TRUCK-03', targetId: 'CAR-B' },
  },
  {
    id: 'loss-20',
    title: 'Radio loss 20 %',
    purpose: 'Main geometry with 20 % independent packet loss on every link. Repeated broadcasts every 5 s must still deliver.',
    expect: ['Drops are logged', 'B still warned via relay or later broadcasts; latency recorded'],
    durationS: 200, night: true, seed: 20, radio: { ...baseRadio, lossPct: 20 }, cellZones: deadZone,
    vehicles: [truck(), carA(), carB()], background: bg, focus: { truckId: 'TRUCK-01', relayId: 'CAR-A', targetId: 'CAR-B' },
  },
  {
    id: 'loss-5',
    title: 'Radio loss 5 %',
    purpose: 'Main geometry with 5 % independent packet loss on every link.',
    expect: ['B warned beyond direct range', 'Drops logged'],
    durationS: 200, night: true, seed: 5, radio: { ...baseRadio, lossPct: 5 }, cellZones: deadZone,
    vehicles: [truck(), carA(), carB()], background: bg, focus: { truckId: 'TRUCK-01', relayId: 'CAR-A', targetId: 'CAR-B' },
  },
  {
    id: 'dense',
    title: 'Relay storm: eight equipped receivers',
    purpose: 'Eight receivers between 0.3 and 3.3 km behind the truck. Duplicate suppression, redundant-forward cancellation and the three-hop limit must keep airtime bounded.',
    expect: ['Each receiver alerts at most once per event', 'Redundant forwards cancelled', 'Hop count never exceeds 3'],
    durationS: 160, night: true, seed: 8, radio: { ...baseRadio }, cellZones: deadZone,
    vehicles: [truck(), carA(), carB(),
      ...[300, 700, 1600, 1900, 2900, 3300].map((gap, i): VehicleSpec => ({
        id: `CAR-${'CDEFGH'[i]}`, label: `Car ${'CDEFGH'[i]}`, kind: 'car', cw: 'NB', ch0: STOP_CH - gap - CAR_MS * T_FIRST_TX,
        lateralM: i % 2 ? 1.75 : -1.75, kmh: 80, device: { id: `CAR-${'CDEFGH'[i]}`, role: 'receiver' }, driver: 'responsive',
      }))],
    background: bg, focus: { truckId: 'TRUCK-01', relayId: 'CAR-A', targetId: 'CAR-B' },
  },
  {
    id: 'faults',
    title: 'Duplicates, out-of-order and expired packets',
    purpose: 'Radio model injects duplicate copies, reorders revisions and holds one packet past its 30 s lifetime.',
    expect: ['Duplicates suppressed', 'Older revision after newer is ignored', 'Held packet dropped as expired', 'No double alert'],
    durationS: 200, night: true, seed: 33,
    radio: { ...baseRadio, faults: { duplicatePct: 30, reorderPct: 25, reorderHoldMs: 6000, delayOnce: { afterS: 75, holdMs: 40000 }, lateProvisional: { afterS: 49, holdMs: 14000 }, corruptPct: 3 } },
    cellZones: deadZone, vehicles: [truck(), carA(), carB()], background: bg,
    focus: { truckId: 'TRUCK-01', relayId: 'CAR-A', targetId: 'CAR-B' },
  },
];

export function scenarioById(id: string): Scenario | undefined {
  return SCENARIOS.find((s) => s.id === id);
}
