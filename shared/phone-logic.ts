// Phone-side warning policy (paired phone behind a TruckShield receiver, via the simulated local bridge).
//
// Rule: the phone may only raise a FRESH warning (banner + chime) from a live bridge message
// whose hazard broadcast is younger than the packet lifetime. Anything else it knows about, such as
// an earlier hazard it cached on a previous drive or synced from the cloud before losing signal,
// can be shown as an "earlier report" with its age, silently, and never as a fresh warning.

export const FRESH_TTL_MS = 30_000;        // same lifetime as the radio packet (firmware kTtlMs)
export const CACHE_KEEP_MS = 6 * 3600_000; // keep earlier reports for six hours of display

export interface BridgeHazard {
  type: 'alert' | 'update' | 'end' | 'expired' | 'clear' | 'status' | 'upload';
  eventId?: string;
  state?: string;
  revision?: number;
  distM?: number;
  hop?: number;
  lastBroadcastMs?: number;
  detectedAtMs?: number;
  lat?: number;
  lon?: number;
  tMs: number;
  reason?: string;
  why?: string;
  heldMs?: number;
}

export interface CachedHazard {
  eventId: string;
  lat: number;
  lon: number;
  state: string;
  lastBroadcastMs: number;
  learnedAtMs: number;
  source: 'bridge' | 'cloud-sync';
}

export interface PhoneState {
  active?: { eventId: string; state: string; distM: number; hop: number; revision: number; sinceMs: number; lastBroadcastMs: number };
  ended?: { eventId: string; why: string; atMs: number };
  cache: CachedHazard[];
  announced: Set<string>; // `${eventId}:p|c` already announced with a chime (no speech: presenter narrates)
}

// No speech output by design: alerts are visual plus a short chime that the global mute silences.
export type PhoneEffect =
  | { kind: 'chime' }
  | { kind: 'clear-chime' }
  | { kind: 'ignored'; why: string };

export function initialPhoneState(cache: CachedHazard[] = []): PhoneState {
  return { cache: [...cache], announced: new Set() };
}

export const isFresh = (lastBroadcastMs: number | undefined, nowMs: number) =>
  lastBroadcastMs !== undefined && nowMs - lastBroadcastMs >= -2000 && nowMs - lastBroadcastMs <= FRESH_TTL_MS;

/** Apply one bridge message at phone time nowMs. Returns the new state and the side effects to run. */
export function onBridge(s: PhoneState, m: BridgeHazard, nowMs: number): { state: PhoneState; effects: PhoneEffect[] } {
  const effects: PhoneEffect[] = [];
  const st: PhoneState = { ...s, cache: [...s.cache], announced: new Set(s.announced) };
  if (m.type === 'alert' || m.type === 'update') {
    if (!m.eventId) return { state: st, effects: [{ kind: 'ignored', why: 'no event id' }] };
    if (!isFresh(m.lastBroadcastMs, nowMs)) {
      // a delayed or replayed bridge message must not create a fresh warning
      return { state: st, effects: [{ kind: 'ignored', why: `stale broadcast (${Math.round((nowMs - (m.lastBroadcastMs ?? 0)) / 1000)} s old)` }] };
    }
    const wasActive = st.active?.eventId === m.eventId;
    st.active = {
      eventId: m.eventId, state: m.state ?? 'HAZARD', distM: m.distM ?? 0, hop: m.hop ?? 0, revision: m.revision ?? 0,
      sinceMs: wasActive ? st.active!.sinceMs : nowMs, lastBroadcastMs: m.lastBroadcastMs!,
    };
    st.ended = undefined;
    const key = `${m.eventId}:${m.state === 'PROVISIONAL' ? 'p' : 'c'}`;
    if (!st.announced.has(key)) {
      st.announced.add(key);
      effects.push({ kind: 'chime' });
    }
    if (m.lat !== undefined && m.lon !== undefined) {
      st.cache = st.cache.filter((c) => c.eventId !== m.eventId);
      st.cache.push({ eventId: m.eventId, lat: m.lat, lon: m.lon, state: m.state ?? 'HAZARD', lastBroadcastMs: m.lastBroadcastMs!, learnedAtMs: nowMs, source: 'bridge' });
    }
  } else if (m.type === 'end' || m.type === 'expired' || m.type === 'clear') {
    if (st.active && (!m.eventId || st.active.eventId === m.eventId)) {
      st.ended = { eventId: st.active.eventId, why: m.type === 'clear' ? 'Hazard cleared by the truck unit' : m.type === 'expired' ? 'No fresh broadcasts: warning expired' : m.reason ?? m.why ?? 'Hazard passed', atMs: nowMs };
      st.active = undefined;
      effects.push({ kind: 'clear-chime' });
    }
    if (m.type === 'clear' && m.eventId) st.cache = st.cache.filter((c) => c.eventId !== m.eventId);
  }
  st.cache = st.cache.filter((c) => nowMs - c.learnedAtMs < CACHE_KEEP_MS);
  return { state: st, effects };
}

/** What the phone shows for cached knowledge: never a fresh warning, only labelled earlier reports. */
export function earlierReports(s: PhoneState, nowMs: number): { eventId: string; ageMin: number; label: string }[] {
  return s.cache
    .filter((c) => c.eventId !== s.active?.eventId && !isFresh(c.lastBroadcastMs, nowMs))
    .map((c) => ({ eventId: c.eventId, ageMin: Math.round((nowMs - c.lastBroadcastMs) / 60000), label: `Earlier report, not current (${Math.round((nowMs - c.lastBroadcastMs) / 60000)} min old)` }));
}
