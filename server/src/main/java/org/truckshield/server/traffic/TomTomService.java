package org.truckshield.server.traffic;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.stereotype.Service;
import org.truckshield.server.config.TsProperties;

/**
 * Optional TomTom Traffic Flow (Flow Segment Data) used only to calibrate synthetic background traffic speeds.
 * The API key stays server-side; the response is cached in memory for 5 minutes and never stored long-term.
 */
@Service
public class TomTomService {
  static final long CACHE_TTL_MS = 300_000L;
  private final TsProperties props;
  private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(4)).build();
  private Map<String, Object> cache;
  private long cachedAt;

  public TomTomService(TsProperties props) { this.props = props; }

  public synchronized Map<String, Object> flow() {
    Map<String, Object> m = new LinkedHashMap<>();
    String key = props.tomtom() == null ? null : props.tomtom().apiKey();
    if (key == null || key.isBlank()) {
      m.put("available", false);
      m.put("provider", "offline-seeded");
      m.put("reason", "TOMTOM_API_KEY not configured; simulator uses the labelled offline seeded traffic profile");
      return m;
    }
    long now = System.currentTimeMillis();
    if (cache != null && now - cachedAt < CACHE_TTL_MS) {
      Map<String, Object> copy = new LinkedHashMap<>(cache);
      copy.put("cached", true);
      copy.put("cacheAgeS", Math.max(0L, (now - cachedAt) / 1000L));
      copy.put("cacheTtlS", CACHE_TTL_MS / 1000L);
      return copy;
    }
    try {
      String url = props.tomtom().effectiveBaseUrl()
          + "/traffic/services/4/flowSegmentData/absolute/12/json?point="
          + props.tomtom().point() + "&unit=KMPH&key=" + key;
      var res = http.send(HttpRequest.newBuilder(URI.create(url)).timeout(Duration.ofSeconds(6)).GET().build(), HttpResponse.BodyHandlers.ofString());
      if (res.statusCode() != 200) {
        m.put("available", false);
        m.put("provider", "TomTom Traffic Flow API (Flow Segment Data)");
        m.put("reason", "TomTom HTTP " + res.statusCode());
        return m;
      }
      var j = new ObjectMapper().readTree(res.body()).path("flowSegmentData");
      m.put("available", true);
      m.put("provider", "TomTom Traffic Flow API (Flow Segment Data)");
      m.put("point", props.tomtom().point());
      m.put("currentSpeed", j.path("currentSpeed").asDouble());
      m.put("freeFlowSpeed", j.path("freeFlowSpeed").asDouble());
      m.put("confidence", j.path("confidence").asDouble());
      m.put("frc", j.path("frc").asText());
      m.put("fetchedAt", Instant.now().toString());
      m.put("cached", false);
      m.put("cacheAgeS", 0L);
      m.put("cacheTtlS", CACHE_TTL_MS / 1000L);
      cache = m;
      cachedAt = now;
      return new LinkedHashMap<>(m);
    } catch (Exception e) {
      m.put("available", false);
      m.put("provider", "TomTom Traffic Flow API (Flow Segment Data)");
      m.put("reason", "TomTom request failed: " + e.getClass().getSimpleName());
      return m;
    }
  }
}
