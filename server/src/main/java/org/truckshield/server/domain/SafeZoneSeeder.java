package org.truckshield.server.domain;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.File;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;
import org.truckshield.server.config.TsProperties;

/** Seeds safe zones (fuel forecourts and the toll plaza from OpenStreetMap, version 1). */
@Component
public class SafeZoneSeeder {
  private static final Logger log = LoggerFactory.getLogger(SafeZoneSeeder.class);
  private final Repo repo;
  private final TsProperties props;

  public SafeZoneSeeder(Repo repo, TsProperties props) { this.repo = repo; this.props = props; }

  @EventListener(ApplicationReadyEvent.class)
  public void seed() {
    if (repo.safeZoneCount() > 0) return;
    File f = new File(props.routeJson());
    if (!f.exists()) { log.warn("route json {} not found; no safe zones seeded", f.getAbsolutePath()); return; }
    try {
      var j = new ObjectMapper().readTree(f);
      int n = 0;
      for (var z : j.path("safeZones")) {
        repo.insertSafeZone(z.path("id").asText(), z.path("name").asText(), z.path("type").asText(), z.path("lat").asDouble(),
            z.path("lon").asDouble(), z.path("radiusM").asInt(), 1);
        n++;
      }
      log.info("seeded {} safe zones from {}", n, f.getName());
    } catch (Exception e) {
      log.error("safe zone seeding failed", e);
    }
  }
}
