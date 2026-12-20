package org.truckshield.server.api;

import jakarta.servlet.http.HttpServletRequest;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.truckshield.server.config.TsProperties;
import org.truckshield.server.domain.Repo;
import org.truckshield.server.ingest.IngestService;
import org.truckshield.server.ingest.MqttIngest;
import org.truckshield.server.ingest.ScenarioClock;
import org.truckshield.server.traffic.TomTomService;

/** Patrol, phone and device APIs (build.md 7.4). Every response is built from ingested cloud reports only. */
@RestController
@RequestMapping("/api")
public class ApiController {
  private final Repo repo;
  private final IngestService ingest;
  private final MqttIngest mqtt;
  private final ScenarioClock clock;
  private final TomTomService tomtom;
  private final TsProperties props;
  private final JdbcTemplate db;

  public ApiController(Repo repo, IngestService ingest, MqttIngest mqtt, ScenarioClock clock, TomTomService tomtom, TsProperties props, JdbcTemplate db) {
    this.repo = repo;
    this.ingest = ingest;
    this.mqtt = mqtt;
    this.clock = clock;
    this.tomtom = tomtom;
    this.props = props;
    this.db = db;
  }

  @GetMapping("/hazards")
  public List<Map<String, Object>> hazards(@RequestParam(defaultValue = "77.0,12.8,77.8,13.6") String bbox) {
    String[] b = bbox.split(",");
    if (b.length != 4) throw new IllegalArgumentException("bbox=minLon,minLat,maxLon,maxLat");
    return repo.activeHazards(Double.parseDouble(b[0]), Double.parseDouble(b[1]), Double.parseDouble(b[2]), Double.parseDouble(b[3]));
  }

  /** polyline = "lon,lat;lon,lat;..." (the phone's route ahead). */
  @GetMapping("/hazards/route")
  public Map<String, Object> hazardsAlong(@RequestParam String polyline, @RequestParam(defaultValue = "50") double aheadKm) {
    String[] pts = polyline.split(";");
    if (pts.length < 2 || pts.length > 2000) throw new IllegalArgumentException("polyline needs 2..2000 points");
    StringBuilder wkt = new StringBuilder("LINESTRING(");
    for (int i = 0; i < pts.length; i++) {
      String[] ll = pts[i].split(",");
      double lon = Double.parseDouble(ll[0]), lat = Double.parseDouble(ll[1]);
      if (i > 0) wkt.append(',');
      wkt.append(lon).append(' ').append(lat);
    }
    wkt.append(')');
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("aheadKm", aheadKm);
    m.put("serverTimeMs", clock.nowMs());
    m.put("hazards", repo.hazardsAlong(wkt.toString()));
    return m;
  }

  @GetMapping("/safe-zones")
  public Map<String, Object> safeZones(@RequestParam(defaultValue = "0") int version) {
    return Map.of("version", 1, "zones", repo.safeZones(version), "source", "OpenStreetMap contributors (ODbL)");
  }

  @GetMapping("/incidents")
  public List<Map<String, Object>> incidents() { return repo.incidents(); }

  @GetMapping("/incidents/{eventId}")
  public ResponseEntity<Map<String, Object>> incident(@PathVariable String eventId) {
    var m = repo.incident(eventId);
    return m == null ? ResponseEntity.notFound().build() : ResponseEntity.ok(m);
  }

  @GetMapping("/alerts")
  public List<Map<String, Object>> alerts() { return repo.alerts(); }

  @PostMapping("/alerts/{id}/ack")
  public ResponseEntity<Map<String, Object>> ack(@PathVariable long id, @RequestBody(required = false) Map<String, String> body) {
    String by = body == null ? "patrol" : body.getOrDefault("by", "patrol");
    if (!by.matches("[A-Za-z0-9 ._-]{1,40}")) return ResponseEntity.badRequest().build();
    int n = repo.ack(id, by, clock.nowMs());
    List<Map<String, Object>> all = repo.alerts();
    all.stream().filter(a -> ((Number) a.get("id")).longValue() == id).findFirst().ifPresent(a -> ingest.publish((String) a.get("eventId")));
    return n == 1 ? ResponseEntity.ok(Map.of("acknowledged", id, "by", by)) : ResponseEntity.status(HttpStatus.CONFLICT).body(Map.of("error", "unknown or already acknowledged"));
  }

  @GetMapping("/vehicles")
  public List<Map<String, Object>> vehicles() { return repo.vehicles(); }

  @GetMapping("/traffic/flow")
  public Map<String, Object> traffic() { return tomtom.flow(); }

  @GetMapping("/status")
  public Map<String, Object> status() {
    Map<String, Object> m = new LinkedHashMap<>(ingest.status());
    m.put("mqttConnected", mqtt.isConnected());
    m.put("subscriptions", MqttIngest.SUBSCRIPTIONS);
    m.put("db", repo.counts());
    return m;
  }

  /** Demo only (truckshield.demo.admin=true) and only from localhost: wipe incidents between runs. */
  @PostMapping("/admin/reset")
  public ResponseEntity<Map<String, Object>> reset(HttpServletRequest req) {
    String ip = req.getRemoteAddr();
    if (!props.demo().admin() || !(ip.equals("127.0.0.1") || ip.equals("0:0:0:0:0:0:0:1") || ip.equals("::1"))) {
      return ResponseEntity.status(HttpStatus.FORBIDDEN).build();
    }
    repo.resetDemo();
    ingest.resetCounters();
    clock.clear();
    ingest.publishReset();
    return ResponseEntity.ok(Map.of("reset", true));
  }
}
