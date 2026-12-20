package org.truckshield.server.domain;

import java.sql.Array;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

@Repository
public class Repo {
  private final JdbcTemplate db;

  public Repo(JdbcTemplate db) { this.db = db; }

  static Timestamp ts(long ms) { return Timestamp.from(Instant.ofEpochMilli(ms)); }
  static Long ms(Timestamp t) { return t == null ? null : t.toInstant().toEpochMilli(); }

  public MergePolicy.Snapshot snapshot(String eventId) {
    var l = db.query("SELECT state, revision, cleared_revision FROM incidents WHERE event_id = ? FOR UPDATE",
        (rs, i) -> new MergePolicy.Snapshot(rs.getString(1), rs.getInt(2), (Integer) rs.getObject(3)), eventId);
    return l.isEmpty() ? null : l.get(0);
  }

  /** Inserts the raw report; returns false when the dedupe key was already seen. */
  public boolean insertStopEvent(Report r, long receivedMs, String applied) {
    int n = db.update("""
        INSERT INTO stop_events(event_id, revision, sequence, received_at, received_wall, vehicle_id, reporter_id, state, geom,
          started_at, cleared_at, dark, manual, source, queued, upload_at, applied, payload, dedupe_key)
        VALUES (?,?,?,?,now(),?,?,?, ST_SetSRID(ST_MakePoint(?,?),4326)::geography, ?,?,?,?,?,?,?,?, ?::jsonb, ?)
        ON CONFLICT (dedupe_key) DO NOTHING""",
        r.eventId(), r.revision(), r.sequence(), ts(receivedMs), r.vehicleId(), r.reporterId(), r.state(), r.lon(), r.lat(),
        r.detectedAtMs() > 0 ? ts(r.detectedAtMs()) : null, "CLEARED".equals(r.state()) ? ts(receivedMs) : null,
        r.dark(), r.manual(), r.source(), r.queued(), r.uploadAtMs() == null ? null : ts(r.uploadAtMs()), applied,
        r.payloadJson(), r.dedupeKey());
    return n == 1;
  }

  public boolean inSafeZone(double lat, double lon) {
    Integer n = db.queryForObject("SELECT count(*) FROM safe_zones WHERE ST_DWithin(geom, ST_SetSRID(ST_MakePoint(?,?),4326)::geography, radius_m)",
        Integer.class, lon, lat);
    return n != null && n > 0;
  }

  /** Other active stopped incidents within radius (possible queue/jam cluster). */
  public int jamNeighbours(String eventId, double lat, double lon, int radiusM) {
    Integer n = db.queryForObject("""
        SELECT count(*) FROM incidents WHERE event_id <> ? AND classification IN ('HAZARD','JAM','PROVISIONAL')
          AND ST_DWithin(geom, ST_SetSRID(ST_MakePoint(?,?),4326)::geography, ?)""", Integer.class, eventId, lon, lat, radiusM);
    return n == null ? 0 : n;
  }

  public void createIncident(Report r, String classification, boolean jamFlag, long receivedMs) {
    db.update("""
        INSERT INTO incidents(event_id, vehicle_id, source_pseudo, state, classification, revision, cleared_revision, geom, lat, lon,
          carriageway, detected_at, first_received_at, first_source, first_reporter, last_received_at, cleared_at, dark, manual, jam,
          report_count, reporters)
        VALUES (?,?,?,?,?,?,?, ST_SetSRID(ST_MakePoint(?,?),4326)::geography, ?,?,?,?,?,?,?,?,?,?,?,?,1, ARRAY[?])""",
        r.eventId(), r.vehicleId(), r.sourcePseudo(), r.state(), classification, r.revision(),
        "CLEARED".equals(r.state()) ? r.revision() : null, r.lon(), r.lat(), r.lat(), r.lon(), r.carriageway(),
        ts(r.detectedAtMs()), ts(receivedMs), r.source(), r.reporterId(), ts(receivedMs),
        "CLEARED".equals(r.state()) ? ts(receivedMs) : null, r.dark(), r.manual(), jamFlag, r.reporterId());
  }

  public void applyRevision(Report r, String classification, boolean jamFlag, long receivedMs) {
    boolean clear = "CLEARED".equals(r.state());
    db.update("""
        UPDATE incidents SET state=?, classification=?, revision=?, cleared_revision=COALESCE(?, cleared_revision),
          geom=ST_SetSRID(ST_MakePoint(?,?),4326)::geography, lat=?, lon=?, last_received_at=?,
          cleared_at=COALESCE(cleared_at, ?), dark=?, manual=(manual OR ?), jam=(jam OR ?),
          vehicle_id=COALESCE(vehicle_id, ?), detected_at=LEAST(detected_at, ?)
        WHERE event_id=?""",
        r.state(), classification, r.revision(), clear ? r.revision() : null, r.lon(), r.lat(), r.lat(), r.lon(), ts(receivedMs),
        clear ? ts(receivedMs) : null, r.dark(), r.manual(), jamFlag, r.vehicleId(), ts(r.detectedAtMs()),
        r.eventId());
  }

  public void touch(Report r, long receivedMs) {
    db.update("""
        UPDATE incidents SET last_received_at=GREATEST(last_received_at, ?), report_count=report_count+1,
          reporters=CASE WHEN ? = ANY(reporters) THEN reporters ELSE array_append(reporters, ?) END,
          vehicle_id=COALESCE(vehicle_id, ?)
        WHERE event_id=?""", ts(receivedMs), r.reporterId(), r.reporterId(), r.vehicleId(), r.eventId());
  }

  public void upsertVehicle(String id, String type, double lat, double lon, String state, long seenMs, String fw) {
    db.update("""
        INSERT INTO vehicles(id, type, last_seen, last_lat, last_lon, state, fw) VALUES (?,?,?,?,?,?,?)
        ON CONFLICT (id) DO UPDATE SET last_seen=EXCLUDED.last_seen, last_lat=EXCLUDED.last_lat, last_lon=EXCLUDED.last_lon,
          state=EXCLUDED.state, fw=COALESCE(EXCLUDED.fw, vehicles.fw)""", id, type, ts(seenMs), lat, lon, state, fw);
  }

  public boolean insertAlert(String eventId, String kind, long createdMs, String message) {
    return db.update("INSERT INTO alerts(event_id, kind, created_at, message) VALUES (?,?,?,?) ON CONFLICT (event_id, kind) DO NOTHING",
        eventId, kind, ts(createdMs), message) == 1;
  }

  public int ack(long id, String by, long atMs) {
    return db.update("UPDATE alerts SET acknowledged_by=?, acknowledged_at=? WHERE id=? AND acknowledged_at IS NULL", by, ts(atMs), id);
  }

  public List<Map<String, Object>> incidents() {
    return db.query("SELECT * FROM incidents ORDER BY first_received_at DESC", (rs, i) -> incidentRow(rs));
  }

  public Map<String, Object> incident(String eventId) {
    var l = db.query("SELECT * FROM incidents WHERE event_id=?", (rs, i) -> incidentRow(rs), eventId);
    if (l.isEmpty()) return null;
    var m = l.get(0);
    m.put("reports", db.queryForList("""
        SELECT id, revision, sequence, state, source, reporter_id AS "reporterId", queued, applied,
          (extract(epoch from received_at)*1000)::bigint AS "receivedAtMs", (extract(epoch from upload_at)*1000)::bigint AS "uploadAtMs"
        FROM stop_events WHERE event_id=? ORDER BY received_at, id""", eventId));
    m.put("alerts", alertsFor(eventId));
    return m;
  }

  public List<Map<String, Object>> activeHazards(double minLon, double minLat, double maxLon, double maxLat) {
    return db.query("""
        SELECT * FROM incidents WHERE classification IN ('HAZARD','PROVISIONAL','JAM')
          AND lon BETWEEN ? AND ? AND lat BETWEEN ? AND ? ORDER BY detected_at""",
        (rs, i) -> incidentRow(rs), minLon, maxLon, minLat, maxLat);
  }

  /** Hazards within 150 m of a route polyline given as WKT LINESTRING (lon lat, ...). */
  public List<Map<String, Object>> hazardsAlong(String wktLine) {
    return db.query("""
        SELECT *, ST_LineLocatePoint(ST_GeomFromText(?,4326), geom::geometry) AS frac FROM incidents
        WHERE classification IN ('HAZARD','PROVISIONAL','JAM') AND ST_DWithin(geom, ST_GeomFromText(?,4326)::geography, 150)
        ORDER BY frac""", (rs, i) -> {
          var m = incidentRow(rs);
          m.put("routeFraction", rs.getDouble("frac"));
          return m;
        }, wktLine, wktLine);
  }

  public List<Map<String, Object>> alerts() {
    return db.queryForList("""
        SELECT id, event_id AS "eventId", kind, message, acknowledged_by AS "acknowledgedBy",
          (extract(epoch from created_at)*1000)::bigint AS "createdAtMs", (extract(epoch from acknowledged_at)*1000)::bigint AS "acknowledgedAtMs"
        FROM alerts ORDER BY created_at DESC""");
  }

  List<Map<String, Object>> alertsFor(String eventId) {
    return db.queryForList("""
        SELECT id, kind, message, acknowledged_by AS "acknowledgedBy", (extract(epoch from created_at)*1000)::bigint AS "createdAtMs",
          (extract(epoch from acknowledged_at)*1000)::bigint AS "acknowledgedAtMs" FROM alerts WHERE event_id=? ORDER BY created_at""", eventId);
  }

  public List<Map<String, Object>> escalationCandidates(long olderThanMs) {
    return db.queryForList("SELECT event_id, detected_at FROM incidents WHERE classification='HAZARD' AND detected_at < ?", ts(olderThanMs));
  }

  public List<Map<String, Object>> vehicles() {
    return db.queryForList("SELECT id, type, state, fw, last_lat AS \"lat\", last_lon AS \"lon\", (extract(epoch from last_seen)*1000)::bigint AS \"lastSeenMs\" FROM vehicles ORDER BY id");
  }

  public List<Map<String, Object>> safeZones(int sinceVersion) {
    return db.queryForList("SELECT id, name, type, ST_Y(geom::geometry) AS lat, ST_X(geom::geometry) AS lon, radius_m AS \"radiusM\", version FROM safe_zones WHERE version > ? ORDER BY id", sinceVersion);
  }

  public int safeZoneCount() {
    Integer n = db.queryForObject("SELECT count(*) FROM safe_zones", Integer.class);
    return n == null ? 0 : n;
  }

  public void insertSafeZone(String id, String name, String type, double lat, double lon, int radius, int version) {
    db.update("INSERT INTO safe_zones(id,name,type,geom,radius_m,version) VALUES (?,?,?, ST_SetSRID(ST_MakePoint(?,?),4326)::geography, ?, ?) ON CONFLICT (id) DO NOTHING",
        id, name, type, lon, lat, radius, version);
  }

  public void resetDemo() {
    db.update("TRUNCATE incidents, stop_events, alerts, vehicles RESTART IDENTITY");
  }

  public Map<String, Object> counts() {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("incidents", db.queryForObject("SELECT count(*) FROM incidents", Long.class));
    m.put("reports", db.queryForObject("SELECT count(*) FROM stop_events", Long.class));
    m.put("alerts", db.queryForObject("SELECT count(*) FROM alerts", Long.class));
    m.put("safeZones", safeZoneCount());
    m.put("postgis", db.queryForObject("SELECT postgis_lib_version()", String.class));
    return m;
  }

  private Map<String, Object> incidentRow(ResultSet rs) throws SQLException {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("eventId", rs.getString("event_id"));
    m.put("vehicleId", rs.getString("vehicle_id"));
    m.put("sourcePseudo", rs.getString("source_pseudo"));
    m.put("state", rs.getString("state"));
    m.put("classification", rs.getString("classification"));
    m.put("revision", rs.getInt("revision"));
    m.put("lat", rs.getDouble("lat"));
    m.put("lon", rs.getDouble("lon"));
    m.put("carriageway", rs.getString("carriageway"));
    m.put("detectedAtMs", ms(rs.getTimestamp("detected_at")));
    m.put("firstReceivedAtMs", ms(rs.getTimestamp("first_received_at")));
    m.put("lastReceivedAtMs", ms(rs.getTimestamp("last_received_at")));
    m.put("clearedAtMs", ms(rs.getTimestamp("cleared_at")));
    m.put("firstSource", rs.getString("first_source"));
    m.put("firstReporter", rs.getString("first_reporter"));
    m.put("dark", rs.getBoolean("dark"));
    m.put("manual", rs.getBoolean("manual"));
    m.put("jam", rs.getBoolean("jam"));
    m.put("reportCount", rs.getInt("report_count"));
    Array a = rs.getArray("reporters");
    m.put("reporters", a == null ? List.of() : new ArrayList<>(Arrays.asList((String[]) a.getArray())));
    return m;
  }
}
