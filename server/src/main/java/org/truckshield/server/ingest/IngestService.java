package org.truckshield.server.ingest;

import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.atomic.AtomicLong;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import org.truckshield.server.config.TsProperties;
import org.truckshield.server.domain.MergePolicy;
import org.truckshield.server.domain.MergePolicy.Decision;
import org.truckshield.server.domain.Repo;
import org.truckshield.server.domain.Report;

/** validate -> dedupe -> merge -> classify -> persist -> publish (build.md 7.2). */
@Service
public class IngestService {
  private static final Logger log = LoggerFactory.getLogger(IngestService.class);
  private static final DateTimeFormatter HM = DateTimeFormatter.ofPattern("HH:mm:ss").withZone(ZoneId.of("Asia/Kolkata"));
  private final Repo repo;
  private final ScenarioClock clock;
  private final SimpMessagingTemplate ws;
  private final TransactionTemplate tx;
  private final TsProperties props;
  public final AtomicLong accepted = new AtomicLong(), duplicates = new AtomicLong(), rejected = new AtomicLong(),
      stale = new AtomicLong(), tombstoned = new AtomicLong();
  private volatile long lastIngestMs = 0;

  public IngestService(Repo repo, ScenarioClock clock, SimpMessagingTemplate ws, TransactionTemplate tx, TsProperties props) {
    this.repo = repo;
    this.clock = clock;
    this.ws = ws;
    this.tx = tx;
    this.props = props;
  }

  public void handle(String topic, String payload) {
    try {
      var parsed = ReportParser.parse(topic, payload);
      if (topic.endsWith("/heartbeat")) heartbeat(topic, payload);
      if (parsed.isEmpty()) return;
      ingest(parsed.get());
    } catch (ReportParser.ValidationException e) {
      rejected.incrementAndGet();
      log.warn("rejected {}: {}", topic, e.getMessage());
    } catch (Exception e) {
      rejected.incrementAndGet();
      log.error("ingest failure on {}", topic, e);
    }
  }

  private void heartbeat(String topic, String payload) {
    try {
      var j = new com.fasterxml.jackson.databind.ObjectMapper().readTree(payload);
      String id = topic.split("/")[2];
      repo.upsertVehicle(id, "truck", j.path("lat").asDouble(), j.path("lon").asDouble(), j.path("state").asText(), clock.nowMs(), j.path("fw").asText(null));
    } catch (Exception ignored) { }
  }

  public Decision ingest(Report r) {
    long now = clock.nowMs();
    Decision d = tx.execute(s -> {
      MergePolicy.Snapshot snap = repo.snapshot(r.eventId());
      Decision dec = MergePolicy.decide(snap, r);
      String applied = switch (dec) {
        case STALE_REVISION -> "stale-revision";
        case CLEARED_TOMBSTONE -> "cleared-tombstone";
        default -> "applied";
      };
      if (!repo.insertStopEvent(r, now, applied)) return null; // duplicate delivery
      boolean safe = repo.inSafeZone(r.lat(), r.lon()) && !r.manual();
      int jam = repo.jamNeighbours(r.eventId(), r.lat(), r.lon(), props.jamRadiusM());
      String cls = MergePolicy.classify(r.state(), r.manual(), safe && !"HAZARD".equals(r.state()), jam);
      // possible queue: keep the flag even when independent breakdown evidence (manual) keeps it a HAZARD
      boolean jamFlag = jam >= 2 || "QUEUE".equals(r.state());
      switch (dec) {
        case CREATE -> repo.createIncident(r, cls, jamFlag, now);
        case APPLY -> { repo.applyRevision(r, cls, jamFlag, now); repo.touch(r, now); }
        default -> repo.touch(r, now);
      }
      if (r.vehicleId() != null) repo.upsertVehicle(r.vehicleId(), "truck", r.lat(), r.lon(), r.state(), now, null);
      if ("MULE".equals(r.source())) repo.upsertVehicle(r.reporterId(), "receiver", r.lat(), r.lon(), "UPLOADED", now, null);
      if ((dec == Decision.CREATE || dec == Decision.APPLY) && "HAZARD".equals(cls)) {
        long delay = now - r.detectedAtMs();
        String msg = String.format("Stopped vehicle %s at %.5f, %.5f. Detected %s IST, first report %s IST via %s %s (%s after detection).",
            r.vehicleId() != null ? r.vehicleId() : "pseudonym " + r.sourcePseudo(), r.lat(), r.lon(),
            HM.format(Instant.ofEpochMilli(r.detectedAtMs())), HM.format(Instant.ofEpochMilli(now)),
            "MULE".equals(r.source()) ? "receiver" : "truck", r.reporterId() + ("MULE".equals(r.source()) ? " (paired phone)" : ""),
            humanDelay(delay));
        repo.insertAlert(r.eventId(), delay > 60_000 ? "LATE_REPORT" : "NEW_HAZARD", now, msg);
      }
      return dec;
    });
    if (d == null) { duplicates.incrementAndGet(); return null; }
    lastIngestMs = now;
    switch (d) {
      case STALE_REVISION -> stale.incrementAndGet();
      case CLEARED_TOMBSTONE -> tombstoned.incrementAndGet();
      default -> accepted.incrementAndGet();
    }
    log.info("{} {} rev {} {} via {} {} -> {}", r.eventId(), r.state(), r.revision(), r.source(), r.reporterId(), r.queued() ? "(queued)" : "", d);
    publish(r.eventId());
    return d;
  }

  public void publish(String eventId) {
    var inc = repo.incident(eventId);
    if (inc != null) ws.convertAndSend("/topic/hazards", inc);
    ws.convertAndSend("/topic/alerts", repo.alerts());
    ws.convertAndSend("/topic/status", status());
  }

  public Map<String, Object> status() {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("serverTimeMs", clock.nowMs());
    m.put("scenarioClock", clock.isScenario());
    m.put("lastIngestMs", lastIngestMs == 0 ? null : lastIngestMs);
    m.put("accepted", accepted.get());
    m.put("duplicates", duplicates.get());
    m.put("staleRevisions", stale.get());
    m.put("clearedTombstones", tombstoned.get());
    m.put("rejected", rejected.get());
    return m;
  }

  public void publishReset() {
    ws.convertAndSend("/topic/reset", Map.of("reset", true, "serverTimeMs", clock.nowMs()));
    ws.convertAndSend("/topic/alerts", repo.alerts());
  }

  public void resetCounters() {
    accepted.set(0); duplicates.set(0); rejected.set(0); stale.set(0); tombstoned.set(0); lastIngestMs = 0;
  }

  static String humanDelay(long ms) {
    long s = Math.max(0, ms / 1000);
    return s < 60 ? s + " s" : (s / 60) + " min " + (s % 60) + " s";
  }
}
