package org.truckshield.server.ingest;

import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.truckshield.server.config.TsProperties;
import org.truckshield.server.domain.Repo;

/** Every few seconds (scenario clock): a HAZARD older than 15 min becomes a PATROL_ALERT (7.2). */
@Component
public class EscalationScheduler {
  private final Repo repo;
  private final ScenarioClock clock;
  private final TsProperties props;
  private final IngestService ingest;

  public EscalationScheduler(Repo repo, ScenarioClock clock, TsProperties props, IngestService ingest) {
    this.repo = repo;
    this.clock = clock;
    this.props = props;
    this.ingest = ingest;
  }

  // checked every 5 s of wall time so accelerated scenario clocks are honoured
  @Scheduled(fixedDelay = 5000)
  public void escalate() {
    long now = clock.nowMs();
    long cutoff = now - props.escalationMinutes() * 60_000L;
    for (var row : repo.escalationCandidates(cutoff)) {
      String ev = (String) row.get("event_id");
      if (repo.insertAlert(ev, "PATROL_ALERT", now,
          "Hazard " + ev + " has remained a confirmed stopped-vehicle hazard for more than " + props.escalationMinutes() + " minutes. Dispatch patrol.")) {
        ingest.publish(ev);
      }
    }
  }
}
