package org.truckshield.server.ingest;

import org.springframework.stereotype.Component;

/**
 * Time source. In the demo the scenario engine publishes sim/clock (an NTP stand-in) so that
 * "received at" times live on the same scenario clock as device timestamps across pause and speed
 * changes. Without a clock message the server uses its wall clock, as a deployment would.
 */
@Component
public class ScenarioClock {
  private volatile long simMs = 0;
  private volatile long wallAtSim = 0;
  private volatile double speed = 1;

  public void update(long tMs, double spd) {
    simMs = tMs;
    wallAtSim = System.currentTimeMillis();
    speed = spd;
  }

  public long nowMs() {
    if (simMs == 0) return System.currentTimeMillis();
    long dWall = System.currentTimeMillis() - wallAtSim;
    // lockstep ticks are 100 ms; never extrapolate more than one tick past the last clock message
    long extra = (long) Math.min(100, dWall * (speed <= 0 ? 1 : speed));
    return simMs + Math.max(0, extra);
  }

  public boolean isScenario() { return simMs != 0; }

  public void clear() { simMs = 0; }
}
