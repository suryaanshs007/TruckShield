package org.truckshield.server.ingest;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.Optional;
import java.util.regex.Pattern;
import org.truckshield.server.domain.MergePolicy;
import org.truckshield.server.domain.Report;

/** Validates and normalises cloud messages (schema, GPS sanity, identifiers). */
public final class ReportParser {
  private static final ObjectMapper M = new ObjectMapper();
  private static final Pattern EVENT = Pattern.compile("^[0-9a-f]{8}$");
  private static final Pattern DEVICE = Pattern.compile("^[A-Z0-9-]{3,24}$");

  private ReportParser() {}

  public static Optional<Report> parse(String topic, String payload) throws ValidationException {
    String[] p = topic.split("/");
    if (p.length < 3 || !"v1".equals(p[0])) throw new ValidationException("topic");
    if ("sms".equals(p[1])) return parseSms(p[2], payload);
    JsonNode j;
    try { j = M.readTree(payload); } catch (Exception e) { throw new ValidationException("json"); }
    if ("trucks".equals(p[1]) && p.length == 4 && "status".equals(p[3])) {
      String id = p[2];
      requireDevice(id);
      String state = j.path("state").asText();
      if ("MOVING".equals(state) || "STOP_CANDIDATE".equals(state)) return Optional.empty();
      String st = MergePolicy.normaliseState(state);
      if (st == null) throw new ValidationException("state " + state);
      String ev = j.path("eventId").asText();
      if (!EVENT.matcher(ev).matches() || "00000000".equals(ev)) {
        if ("SAFE_STOP".equals(st)) ev = String.format("%08x", (id + j.path("stoppedSince").asLong()).hashCode());
        else throw new ValidationException("eventId");
      }
      double lat = j.path("lat").asDouble(), lon = j.path("lon").asDouble();
      checkPos(lat, lon);
      long detected = j.path("detectedAtMs").asLong(j.path("stoppedSince").asLong() * 1000);
      return Optional.of(new Report(ev, j.path("revision").asInt(1), j.path("sequence").asLong(), st, lat, lon, detected,
          j.has("uploadMs") ? j.path("uploadMs").asLong() : null, "DIRECT", id, id, j.path("pseudo").asText(null),
          j.path("dark").asBoolean(), j.path("manual").asBoolean(), j.path("queued").asBoolean(),
          j.path("carriageway").asText(null), payload));
    }
    if ("mule".equals(p[1])) {
      String rx = p[2];
      requireDevice(rx);
      String ev = j.path("eventId").asText();
      if (!EVENT.matcher(ev).matches()) throw new ValidationException("eventId");
      String st = MergePolicy.normaliseState(j.path("state").asText());
      if (st == null) throw new ValidationException("state");
      double lat = j.path("lat").asDouble(), lon = j.path("lon").asDouble();
      checkPos(lat, lon);
      return Optional.of(new Report(ev, j.path("revision").asInt(1), j.path("heardAtMs").asLong(), st, lat, lon,
          j.path("detectedAtMs").asLong(), j.path("uploadMs").asLong(), "MULE", rx, null, j.path("source").asText(null),
          j.path("dark").asBoolean(), j.path("manual").asBoolean(), true, null, payload));
    }
    if ("trucks".equals(p[1]) && p.length == 4 && "heartbeat".equals(p[3])) return Optional.empty();
    throw new ValidationException("unsupported topic " + topic);
  }

  /** SMS fallback body: TS1,<truck>,<event>,<rev>,<state>,<lat>,<lon>,<unix s> */
  static Optional<Report> parseSms(String id, String payload) throws ValidationException {
    String text;
    try { text = M.readTree(payload).path("text").asText(); } catch (Exception e) { throw new ValidationException("json"); }
    String[] f = text.split(",");
    if (f.length != 8 || !"TS1".equals(f[0])) throw new ValidationException("sms format");
    String st = MergePolicy.normaliseState(f[4]);
    if (st == null) throw new ValidationException("sms state");
    double lat = Double.parseDouble(f[5]), lon = Double.parseDouble(f[6]);
    checkPos(lat, lon);
    long ts = Long.parseLong(f[7]) * 1000;
    return Optional.of(new Report(f[2], Integer.parseInt(f[3]), ts, st, lat, lon, ts, null, "SMS", id, id, null,
        false, false, false, null, payload));
  }

  static void requireDevice(String id) throws ValidationException {
    if (!DEVICE.matcher(id).matches()) throw new ValidationException("device id");
  }

  static void checkPos(double lat, double lon) throws ValidationException {
    if (!(lat > 6 && lat < 37 && lon > 68 && lon < 98)) throw new ValidationException("position outside India");
  }

  public static class ValidationException extends Exception {
    public ValidationException(String m) { super(m); }
  }
}
