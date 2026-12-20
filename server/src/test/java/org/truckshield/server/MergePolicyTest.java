package org.truckshield.server;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;
import org.truckshield.server.domain.MergePolicy;
import org.truckshield.server.domain.MergePolicy.Decision;
import org.truckshield.server.domain.MergePolicy.Snapshot;
import org.truckshield.server.domain.Report;

class MergePolicyTest {
  static Report r(String state, int rev, String src) {
    return new Report("d3fcba2b", rev, 1, state, 13.18, 77.29, 1797783040000L, null, src, "CAR-A", null, null, true, false, true, null, "{}");
  }

  @Test void createsOnFirstReport() { assertEquals(Decision.CREATE, MergePolicy.decide(null, r("HAZARD", 2, "MULE"))); }

  @Test void newerRevisionApplies() {
    assertEquals(Decision.APPLY, MergePolicy.decide(new Snapshot("PROVISIONAL", 1, null), r("HAZARD", 2, "MULE")));
  }

  @Test void olderRevisionIsStale() {
    assertEquals(Decision.STALE_REVISION, MergePolicy.decide(new Snapshot("HAZARD", 2, null), r("PROVISIONAL", 1, "MULE")));
  }

  @Test void clearanceBeforeQueuedHazardIsNotResurrected() {
    // B uploads the clearance (rev 3) first; A's queued hazard (rev 2) arrives later
    var afterClear = new Snapshot("CLEARED", 3, 3);
    assertEquals(Decision.CLEARED_TOMBSTONE, MergePolicy.decide(afterClear, r("HAZARD", 2, "MULE")));
    assertEquals(Decision.REFRESH, MergePolicy.decide(afterClear, r("CLEARED", 3, "DIRECT")));
  }

  @Test void newRevisionAfterClearanceApplies() {
    assertEquals(Decision.APPLY, MergePolicy.decide(new Snapshot("CLEARED", 3, 3), r("HAZARD", 4, "DIRECT")));
  }

  @Test void classification() {
    assertEquals("HAZARD", MergePolicy.classify("HAZARD", false, false, 0));
    assertEquals("PROVISIONAL", MergePolicy.classify("PROVISIONAL", false, false, 5));
    assertEquals("JAM", MergePolicy.classify("HAZARD", false, false, 3));
    assertEquals("HAZARD", MergePolicy.classify("HAZARD", true, false, 3), "manual breakdown survives jam");
    assertEquals("SAFE_STOP", MergePolicy.classify("SAFE_STOP", false, true, 0));
    assertEquals("JAM", MergePolicy.classify("QUEUE", false, false, 0));
    assertEquals("CLEARED", MergePolicy.classify("CLEARED", true, false, 0));
  }
}
