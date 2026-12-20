// The single audio gate every TruckShield page uses. Contract under test:
//   muted requests are dropped (never queued), muting cuts what is playing, unmuting plays nothing
//   retroactively, and nothing sounds before the browser's first user gesture.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAudioGate, type AudioBackend, type SoundKind, type Voice } from '../src/lib/audio';

function fakeBackend() {
  const log: string[] = [];
  const voices: { kind: SoundKind; stopped: boolean }[] = [];
  const b: AudioBackend = {
    play(kind) {
      const rec = { kind, stopped: false };
      voices.push(rec);
      log.push(`play:${kind}`);
      const v: Voice = { stop: () => { rec.stopped = true; log.push(`stop:${kind}`); } };
      return [v];
    },
    suspend() { log.push('suspend'); },
    resume() { log.push('resume'); },
  };
  return { b, log, voices };
}

test('nothing plays before the first user gesture (autoplay policy)', () => {
  const { b, voices } = fakeBackend();
  const g = createAudioGate(b);
  assert.equal(g.play('chime'), false);
  assert.equal(voices.length, 0);
  g.unlock();
  assert.equal(g.play('chime'), true);
  assert.equal(voices.length, 1);
});

test('muted requests are dropped and never replayed on unmute', () => {
  const { b, voices, log } = fakeBackend();
  const g = createAudioGate(b);
  g.unlock();
  g.setMuted(true);
  for (let i = 0; i < 5; i++) assert.equal(g.play('buzzer', { ms: 150, hz: 2700 }), false);
  assert.equal(g.play('chime'), false);
  assert.equal(voices.length, 0);
  assert.equal(g.stats.dropped, 6);
  g.setMuted(false);
  // unmuting resumes the device but starts no sound by itself: no queue exists
  assert.equal(voices.length, 0);
  assert.equal(log.filter((l) => l.startsWith('play')).length, 0);
  assert.equal(g.activeCount(), 0);
  // the next real event after unmute plays normally
  assert.equal(g.play('chime'), true);
  assert.equal(voices.length, 1);
});

test('muting stops every sound already playing and suspends output', () => {
  const { b, voices, log } = fakeBackend();
  const g = createAudioGate(b);
  g.unlock();
  g.play('chime');
  g.play('buzzer', { ms: 400, hz: 2700 });
  assert.equal(g.activeCount(), 2);
  g.setMuted(true);
  assert.ok(voices.every((v) => v.stopped));
  assert.equal(g.activeCount(), 0);
  assert.equal(g.stats.cut, 2);
  assert.equal(log.at(-1), 'suspend');
});

test('a gate created muted (persisted state) stays silent after unlock', () => {
  const { b, voices, log } = fakeBackend();
  const g = createAudioGate(b, true);
  g.unlock();
  assert.ok(!log.includes('resume'), 'unlock must not resume output while muted');
  assert.equal(g.play('chime'), false);
  assert.equal(voices.length, 0);
});

test('listeners see each change once; repeated mute is a no-op', () => {
  const { b } = fakeBackend();
  const g = createAudioGate(b);
  const seen: boolean[] = [];
  g.onChange((m) => seen.push(m));
  g.setMuted(true);
  g.setMuted(true);
  g.setMuted(false);
  assert.deepEqual(seen, [true, false]);
});

test('voices that end on their own leave the live set', () => {
  const { b } = fakeBackend();
  let last: Voice | null = null;
  const wrap: AudioBackend = { ...b, play: (k, o) => { const vs = b.play(k, o); last = vs[0]; return vs; } };
  const g = createAudioGate(wrap);
  g.unlock();
  g.play('chime');
  assert.equal(g.activeCount(), 1);
  g.ended(last!);
  assert.equal(g.activeCount(), 0);
  g.setMuted(true);
  assert.equal(g.stats.cut, 0);
});
