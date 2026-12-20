import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_ASSUMPTIONS,
  kmh,
  toKmh,
  unwarned,
  warned,
  timeFromRef,
  windowedTrajectory,
} from '../../shared/physics';

const near = (a: number, b: number, eps = 0.05) => assert.ok(Math.abs(a - b) <= eps, `expected ${a} ≈ ${b} (±${eps})`);

describe('shared/physics deterministic stopping model', () => {
  it('hero run 80 km/h, 2379 m receipt, dry (mu=0.7) matches documented outcomes and full-journey times', () => {
    const v0 = kmh(80);
    const base = unwarned(v0, DEFAULT_ASSUMPTIONS);
    const w = warned(v0, 2379, DEFAULT_ASSUMPTIONS);

    // Unwarned: sees at 50 m, reacts 33.33 m, emergency braking starts at 16.67 m, impacts at 58.6 km/h (~59)
    near(base.reactionM, 33.33, 0.05);
    near(base.brakingM, 35.96, 0.05);
    near(base.stoppingM, 69.29, 0.05);
    near(base.emergencyBrakeStartM, 16.67, 0.05);
    near(toKmh(base.impactMs), 58.6, 0.1);
    assert.equal(base.marginM, 0);
    near(base.timeToObstructionS, 2.25, 0.01);
    near(base.actualTimeFromNoticeS, 2.366, 0.01);
    near(timeFromRef(base, 2379), 107.17, 0.05);

    // Warned: notice at 2379 m (+104.8 s), reacts 33.33 m -> slows 80->40 km/h from 2345.7 m to 2253.1 m,
    // cruises at 40 km/h to 50 m, reacts 16.67 m -> emergency brake starts at 33.33 m, stops 24.34 m short
    near(w.leadTimeGainedS, 104.8, 0.05);
    near(w.slowdownStartM!, 2345.67, 0.05);
    near(w.slowdownEndM!, 2253.07, 0.05);
    near(w.slowdownDistM, 92.59, 0.05);
    near(toKmh(w.speedAtSightingMs), 40, 0.01);
    near(w.emergencyBrakeStartM, 33.33, 0.05);
    near(w.reactionM, 16.67, 0.05);
    near(w.brakingM, 8.99, 0.05);
    near(w.stoppingM, 25.66, 0.05);
    assert.equal(w.impactMs, 0);
    near(w.marginM, 24.34, 0.05);
    near(w.timeToObstructionS, 107.06, 0.05);
    near(w.actualTimeFromNoticeS, 208.45, 0.05);
    near(timeFromRef(w, 2379), 208.45, 0.05);
  });

  it('hero run 80 km/h, 2379 m receipt, wet (mu=0.4)', () => {
    const wet = { ...DEFAULT_ASSUMPTIONS, mu: 0.4 };
    const v0 = kmh(80);
    const base = unwarned(v0, wet);
    const w = warned(v0, 2379, wet);
    near(toKmh(base.impactMs), 68.6, 0.1);
    near(w.stoppingM, 32.4, 0.05);
    near(w.marginM, 17.6, 0.05);
  });

  it('build.md benchmark: 90 km/h with 2000 m warning gives +78 s earlier notice', () => {
    const w = warned(kmh(90), 2000, DEFAULT_ASSUMPTIONS);
    near(w.leadTimeGainedS, 78.0, 0.05);
  });

  it('windowedTrajectory synced at 200 m gate matches analytic outcomes and fits inside 20 s clip with zero offset', () => {
    const v0 = kmh(80);
    const base = unwarned(v0, DEFAULT_ASSUMPTIONS);
    const w = warned(v0, 2379, DEFAULT_ASSUMPTIONS);

    const tBase = windowedTrajectory(v0, 2379, 200, DEFAULT_ASSUMPTIONS, false);
    const tWarn = windowedTrajectory(v0, 2379, 200, DEFAULT_ASSUMPTIONS, true);

    // At clip t = 0: both cars are at exact gap 200 m; unwarned enters at 80 km/h, warned enters already at 40 km/h
    near(tBase.sample(0).gapM, 200, 0.01);
    near(tWarn.sample(0).gapM, 200, 0.01);
    near(toKmh(tBase.entrySpeedMs), 80, 0.01);
    near(toKmh(tWarn.entrySpeedMs), 40, 0.01);

    // Unwarned reaches impact at ~9.12 s with impact speed matching base.impactMs
    let impT = 0, impV = 0;
    for (let t = 0; t < 20; t += 0.001) {
      const s = tBase.sample(t);
      if (s.gapM <= 0) { impT = t; impV = s.v; break; }
    }
    near(impT, 9.116, 0.02);
    near(toKmh(impV), toKmh(base.impactMs), 0.1);

    // Warned stops at ~16.62 s (< 18.4 s so cmpOffset = 0 in 20 s video segment) with margin matching w.marginM
    let stopT = 0, stopGap = 0;
    for (let t = 0; t < 25; t += 0.001) {
      const s = tWarn.sample(t);
      if (s.v <= 0) { stopT = t; stopGap = s.gapM; break; }
    }
    near(stopT, 16.618, 0.02);
    assert.ok(stopT + 1.6 <= 20, `expected stopT (${stopT}) + 1.6 <= 20 so video segment has zero offset`);
    near(stopGap, w.marginM, 0.05);
  });

  it('windowedTrajectory handles short receipt (< 200 m) without starting already slowed', () => {
    const v0 = kmh(80);
    const shortReceiptM = 120; // inside the 200 m window, only 70 m before 50 m sighting
    const w = warned(v0, shortReceiptM, DEFAULT_ASSUMPTIONS);
    const tw = windowedTrajectory(v0, shortReceiptM, 200, DEFAULT_ASSUMPTIONS, true);

    // Entering the 200 m gate BEFORE receipt: still at full 80 km/h!
    near(toKmh(tw.entrySpeedMs), 80, 0.01);
    // At 50 m sighting: speed matches analytic warned().speedAtSightingMs (~67.1 km/h)
    let sightV = 0;
    for (let t = 0; t < 20; t += 0.001) {
      const s = tw.sample(t);
      if (s.gapM <= 50) { sightV = s.v; break; }
    }
    near(toKmh(sightV), toKmh(w.speedAtSightingMs), 0.2);
  });
});
