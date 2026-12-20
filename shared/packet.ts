// JS decoder for the 51-byte firmware hazard frame (mirrors firmware/lib/TruckShieldCore/src/ts_packet.cpp).
export const EPOCH_2026_MS = Date.UTC(2026, 0, 1);
export const STATES = ['?', 'PROVISIONAL', 'CONFIRMED', 'QUEUE', 'CLEARED'] as const;

export interface DecodedPacket {
  eventId: string; source: string; state: string; revision: number; seq: number;
  eventTimeMs: number; originTxMs: number; lat: number; lon: number; heading: number;
  dark: boolean; manual: boolean; hop: number; maxHop: number; sender: string;
  senderLat: number; senderLon: number; ttlS: number; crcOk: boolean;
}

function crc16(b: Uint8Array, n: number) {
  let c = 0xffff;
  for (let i = 0; i < n; i++) {
    c ^= b[i] << 8;
    for (let k = 0; k < 8; k++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
  }
  return c;
}

export function hexToBytes(h: string): Uint8Array {
  const out = new Uint8Array(h.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.substr(i * 2, 2), 16);
  return out;
}

export function decodeHex(hex: string): DecodedPacket | null {
  const b = hexToBytes(hex.trim());
  if (b.length !== 51) return null;
  const dv = new DataView(b.buffer);
  const hx = (o: number) => dv.getUint32(o, true).toString(16).padStart(8, '0');
  const crcOk = crc16(b, 49) === dv.getUint16(49, true);
  return {
    eventId: hx(2), source: hx(6), state: STATES[b[10]] ?? '?', revision: b[11], seq: dv.getUint16(12, true),
    eventTimeMs: EPOCH_2026_MS + dv.getUint32(14, true) * 100, originTxMs: EPOCH_2026_MS + dv.getUint32(18, true) * 100,
    lat: dv.getInt32(22, true) / 1e6, lon: dv.getInt32(26, true) / 1e6, heading: dv.getUint16(30, true) / 10,
    dark: !!(b[32] & 1), manual: !!(b[32] & 2), hop: b[33], maxHop: b[34], sender: hx(35),
    senderLat: dv.getInt32(39, true) / 1e6, senderLon: dv.getInt32(43, true) / 1e6, ttlS: dv.getUint16(47, true), crcOk,
  };
}

/** Semtech AN1200.13 LoRa time on air, explicit header, CRC on. */
export function loraAirtimeMs(bytes: number, sf = 9, bw = 125000, cr = 1, preamble = 8) {
  const tsym = (2 ** sf / bw) * 1000;
  const de = tsym > 16 ? 1 : 0;
  const num = 8 * bytes - 4 * sf + 28 + 16;
  const n = 8 + Math.max(Math.ceil(num / (4 * (sf - 2 * de))) * (cr + 4), 0);
  return (preamble + 4.25) * tsym + n * tsym;
}

/** FNV-1a pseudonym used by firmware (salt 0x5eed7a11) so the observer can label senders. */
export function pseudonym(id: string): string {
  let h = (2166136261 ^ 0x5eed7a11) >>> 0;
  for (const ch of id) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
  return h.toString(16).padStart(8, '0');
}
