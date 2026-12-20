package org.truckshield.server.domain;

/**
 * Pure merge rules for reports of one event (build.md 6.3 / 6.4 / 7.2):
 *  - newer revisions win; older revisions are recorded but never change state;
 *  - a clearance is terminal for every revision <= the cleared revision, so a late upload cannot
 *    resurrect a cleared incident;
 *  - a report with a higher revision than a clearance (new information) is applied.
 */
public final class MergePolicy {
  private MergePolicy() {}

  public enum Decision { CREATE, APPLY, STALE_REVISION, CLEARED_TOMBSTONE, REFRESH }

  public record Snapshot(String state, int revision, Integer clearedRevision) {}

  public static Decision decide(Snapshot existing, Report r) {
    if (existing == null) return Decision.CREATE;
    if (existing.clearedRevision() != null && r.revision() <= existing.clearedRevision()) {
      return "CLEARED".equals(r.state()) ? Decision.REFRESH : Decision.CLEARED_TOMBSTONE;
    }
    if (r.revision() < existing.revision()) return Decision.STALE_REVISION;
    if (r.revision() == existing.revision()) return Decision.REFRESH;
    return Decision.APPLY;
  }

  /** Server classification (7.2). jamNeighbours = other stopped reports nearby on the same carriageway. */
  public static String classify(String state, boolean manual, boolean inSafeZone, int jamNeighbours) {
    if ("CLEARED".equals(state)) return "CLEARED";
    if ("PROVISIONAL".equals(state)) return "PROVISIONAL";
    if (manual) return "HAZARD";                         // manual breakdown overrides
    if ("SAFE_STOP".equals(state) || inSafeZone) return "SAFE_STOP";
    if ("QUEUE".equals(state) || jamNeighbours >= 2) return "JAM";
    return "HAZARD";
  }

  public static String normaliseState(String s) {
    if (s == null) return null;
    return switch (s) {
      case "CONFIRMED", "HAZARD" -> "HAZARD";
      case "PROVISIONAL" -> "PROVISIONAL";
      case "QUEUE" -> "QUEUE";
      case "SAFE_STOP" -> "SAFE_STOP";
      case "CLEARED" -> "CLEARED";
      default -> null;
    };
  }
}
