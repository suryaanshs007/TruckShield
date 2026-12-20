import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialPhoneState, onBridge, earlierReports, FRESH_TTL_MS, type CachedHazard } from '../../shared/phone-logic';

const T = 1_797_783_046_800;
const alert = (over: Record<string, unknown> = {}) => ({ type: 'alert' as const, eventId: 'd3fcba2b', state: 'PROVISIONAL', revision: 1, distM: 2379, hop: 1, lastBroadcastMs: T - 1800, lat: 13.17, lon: 77.30, tMs: T, ...over });

test('fresh bridge alert raises one chime and no speech', () => {
  const { state, effects } = onBridge(initialPhoneState(), alert(), T);
  assert.equal(state.active?.eventId, 'd3fcba2b');
  assert.equal(state.active?.distM, 2379);
  assert.deepEqual(effects.map((e) => e.kind), ['chime']);
});

test('updates do not repeat the chime; a confirmation announces once more', () => {
  let s = onBridge(initialPhoneState(), alert(), T).state;
  const u = onBridge(s, alert({ type: 'update', distM: 2300 }), T + 1000);
  assert.equal(u.effects.length, 0);
  s = u.state;
  const c = onBridge(s, alert({ type: 'update', state: 'CONFIRMED', revision: 2, lastBroadcastMs: T + 12000 }), T + 13000);
  assert.deepEqual(c.effects.map((e) => e.kind), ['chime']);
  const again = onBridge(c.state, alert({ type: 'update', state: 'CONFIRMED', revision: 2, lastBroadcastMs: T + 17000 }), T + 18000);
  assert.equal(again.effects.length, 0);
});

test('a stale cached hazard never produces a fresh warning', () => {
  const cache: CachedHazard[] = [{ eventId: 'old00001', lat: 13.17, lon: 77.30, state: 'CONFIRMED', lastBroadcastMs: T - 40 * 60000, learnedAtMs: T - 40 * 60000, source: 'cloud-sync' }];
  const s = initialPhoneState(cache);
  assert.equal(s.active, undefined);
  const er = earlierReports(s, T);
  assert.equal(er.length, 1);
  assert.match(er[0].label, /Earlier report, not current \(40 min old\)/);
});

test('a replayed or delayed bridge message older than the packet lifetime is ignored', () => {
  const { state, effects } = onBridge(initialPhoneState(), alert({ lastBroadcastMs: T - FRESH_TTL_MS - 5000 }), T);
  assert.equal(state.active, undefined);
  assert.equal(effects[0].kind, 'ignored');
  assert.equal(effects.some((e) => e.kind === 'chime'), false);
});

test('end and clear stop the warning; clear removes the cached hazard', () => {
  let s = onBridge(initialPhoneState(), alert(), T).state;
  const e = onBridge(s, { type: 'end', eventId: 'd3fcba2b', tMs: T + 160000, reason: 'hazard behind (already passed)' }, T + 160000);
  assert.equal(e.state.active, undefined);
  assert.equal(e.state.ended?.why, 'hazard behind (already passed)');
  s = onBridge(initialPhoneState(), alert(), T).state;
  const c = onBridge(s, { type: 'clear', eventId: 'd3fcba2b', tMs: T + 1000 }, T + 1000);
  assert.equal(c.state.cache.length, 0);
  assert.deepEqual(c.effects.map((x) => x.kind), ['clear-chime']);
});

test('cached hazard from this drive becomes an earlier report after it goes stale', () => {
  const s = onBridge(initialPhoneState(), alert(), T).state;
  const ended = onBridge(s, { type: 'expired', eventId: 'd3fcba2b', tMs: T + 40000 }, T + 40000).state;
  const er = earlierReports(ended, T + 40000);
  assert.equal(er.length, 1);
  assert.equal(ended.active, undefined);
});
