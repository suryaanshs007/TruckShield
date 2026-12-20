package org.truckshield.server.domain;

/**
 * A normalised cloud report. Source DIRECT = the truck's own cellular upload, SMS = SMS fallback,
 * MULE = a receiver's stored copy uploaded later through its paired phone.
 */
public record Report(
    String eventId,
    int revision,
    long sequence,
    String state,          // PROVISIONAL | HAZARD | QUEUE | SAFE_STOP | CLEARED
    double lat,
    double lon,
    long detectedAtMs,
    Long uploadAtMs,       // device-side upload time for queued/mule reports
    String source,         // DIRECT | SMS | MULE
    String reporterId,     // truck id or receiver id
    String vehicleId,      // truck id when known
    String sourcePseudo,
    boolean dark,
    boolean manual,
    boolean queued,
    String carriageway,
    String payloadJson) {

  public String dedupeKey() {
    return eventId + "|" + revision + "|" + reporterId + "|" + sequence;
  }
}
