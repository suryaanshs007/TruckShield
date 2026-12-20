// The only place the web app makes sound. Every sound (phone chime, receiver buzzer in the dashboard
// and replay) goes through one gate:
//   * muted  -> the request is dropped, never queued; unmuting does not play anything retroactively
//   * mute() -> every sound already playing stops at once (oscillators stopped, context suspended)
// Mute state is shared by every TruckShield page in this browser (localStorage + BroadcastChannel) and
// with the devices through the engine (POST /engine/api/control {action:'mute'} -> retained sim/mute,
// which the Wokwi firmware obeys). It survives reloads, scenario resets and view switches.
// No speech synthesis anywhere: the presenter narrates.

export interface Voice { stop(): void }
export interface AudioBackend {
  /** start a sound now; returns handles so it can be cut off */
  play(kind: SoundKind, opts: { ms?: number; hz?: number }): Voice[];
  suspend(): void;
  resume(): void;
}
export type SoundKind = 'chime' | 'clear-chime' | 'buzzer';

/** Pure gate (unit-tested in node with a fake backend). */
export function createAudioGate(backend: AudioBackend, initialMuted = false) {
  let muted = initialMuted;
  let unlocked = false;
  const live = new Set<Voice>();
  const listeners = new Set<(m: boolean) => void>();
  const stats = { played: 0, dropped: 0, cut: 0 };
  return {
    get muted() { return muted; },
    get unlocked() { return unlocked; },
    stats,
    /** browsers allow audio only after a user gesture */
    unlock() { unlocked = true; if (!muted) backend.resume(); },
    play(kind: SoundKind, opts: { ms?: number; hz?: number } = {}) {
      if (muted || !unlocked) { stats.dropped++; return false; }
      for (const v of backend.play(kind, opts)) { live.add(v); }
      stats.played++;
      return true;
    },
    /** called by a backend when a voice finishes on its own */
    ended(v: Voice) { live.delete(v); },
    activeCount() { return live.size; },
    setMuted(m: boolean) {
      if (m === muted) return;
      muted = m;
      if (m) {
        for (const v of live) { try { v.stop(); } catch { /* already stopped */ } stats.cut++; }
        live.clear();
        backend.suspend();
      } else if (unlocked) backend.resume();
      for (const l of listeners) l(m);
    },
    onChange(fn: (m: boolean) => void) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}
export type AudioGate = ReturnType<typeof createAudioGate>;

// ------------------------------------------------------------------------- browser backend ------
class WebAudioBackend implements AudioBackend {
  ctx: AudioContext | null = null;
  gate?: AudioGate;
  private ac() { this.ctx ??= new AudioContext(); return this.ctx; }
  play(kind: SoundKind, opts: { ms?: number; hz?: number }): Voice[] {
    const ctx = this.ac();
    if (ctx.state === 'suspended') void ctx.resume();
    const voices: Voice[] = [];
    const tone = (f: number, start: number, dur: number, type: OscillatorType, peak: number) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = type; o.frequency.value = f;
      const t0 = ctx.currentTime + start;
      g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(peak, t0 + 0.015); g.gain.setValueAtTime(peak, t0 + Math.max(0.02, dur - 0.04)); g.gain.exponentialRampToValueAtTime(0.0005, t0 + dur);
      o.connect(g).connect(ctx.destination); o.start(t0); o.stop(t0 + dur + 0.02);
      const v: Voice = { stop: () => { try { o.stop(); o.disconnect(); g.disconnect(); } catch { /* */ } } };
      o.onended = () => this.gate?.ended(v);
      voices.push(v);
    };
    if (kind === 'chime') [880, 660, 880].forEach((f, i) => tone(f, i * 0.16, 0.15, 'sine', 0.22));
    else if (kind === 'clear-chime') [660, 880].forEach((f, i) => tone(f, i * 0.16, 0.15, 'sine', 0.18));
    else tone(opts.hz ?? 2700, 0, Math.max(0.05, (opts.ms ?? 150) / 1000), 'square', 0.05);
    return voices;
  }
  suspend() { if (this.ctx && this.ctx.state === 'running') void this.ctx.suspend(); }
  resume() { if (this.ctx && this.ctx.state === 'suspended') void this.ctx.resume(); }
}

const KEY = 'ts-muted';
const hasWindow = typeof window !== 'undefined';
const backend = new WebAudioBackend();
const stored = hasWindow ? localStorage.getItem(KEY) : null;
// default for a fresh browser: sound ON but locked until the first user gesture
export const audio = createAudioGate(backend, stored === '1');
backend.gate = audio;

const bc = hasWindow && 'BroadcastChannel' in window ? new BroadcastChannel('ts-audio') : null;
let applyingRemote = false;
bc?.addEventListener('message', (e) => { if (typeof e.data?.muted === 'boolean') { applyingRemote = true; setMuted(e.data.muted, 'tab'); applyingRemote = false; } });
if (hasWindow) {
  window.addEventListener('storage', (e) => { if (e.key === KEY && e.newValue) setMuted(e.newValue === '1', 'tab'); });
  // first gesture anywhere unlocks audio (browser autoplay policy)
  const unlock = () => { audio.unlock(); window.removeEventListener('pointerdown', unlock); window.removeEventListener('keydown', unlock); };
  window.addEventListener('pointerdown', unlock);
  window.addEventListener('keydown', unlock);
  (window as any).__audio = audio;
}

export type MuteSource = 'user' | 'tab' | 'engine' | 'init';
/** Set the global mute. 'user' also tells the engine so devices (Wokwi buzzers) follow. */
export function setMuted(m: boolean, source: MuteSource = 'user') {
  const changed = m !== audio.muted;
  audio.setMuted(m);
  if (!hasWindow) return;
  localStorage.setItem(KEY, m ? '1' : '0');
  if (changed && !applyingRemote && source !== 'tab') bc?.postMessage({ muted: m });
  if (source === 'user') {
    fetch('/engine/api/control', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'mute', muted: m }) }).catch(() => { /* engine offline: browser-only mute */ });
  }
}

/** Adopt the engine's device mute state on load (another browser or the phone may have muted). */
export async function syncMuteFromEngine() {
  try {
    const s = await fetch('/engine/api/state').then((r) => r.json());
    if (typeof s?.muted === 'boolean' && s.muted !== audio.muted) setMuted(s.muted, 'engine');
  } catch { /* engine offline */ }
}

export const playChime = (kind: 'chime' | 'clear-chime' = 'chime') => audio.play(kind);
export const playBuzzer = (ms: number, hz: number) => audio.play('buzzer', { ms, hz });
