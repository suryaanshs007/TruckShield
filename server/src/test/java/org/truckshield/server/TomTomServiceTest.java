package org.truckshield.server;

import static org.junit.jupiter.api.Assertions.*;

import com.sun.net.httpserver.HttpServer;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import org.truckshield.server.config.TsProperties;
import org.truckshield.server.traffic.TomTomService;

class TomTomServiceTest {
  private static TsProperties props(String apiKey, String baseUrl) {
    return new TsProperties(
        new TsProperties.Mqtt("tcp://127.0.0.1:1883", "test"),
        "../data/nh48/route.json",
        15,
        300,
        new TsProperties.Demo(false),
        new TsProperties.Tomtom(apiKey, "13.16558,77.31517", baseUrl));
  }

  @Test
  void unconfiguredKeyFallsBackToOfflineSeeded() {
    var svc = new TomTomService(props("", "http://127.0.0.1:1"));
    Map<String, Object> out = svc.flow();
    assertEquals(false, out.get("available"));
    assertEquals("offline-seeded", out.get("provider"));
    assertTrue(String.valueOf(out.get("reason")).contains("TOMTOM_API_KEY"));
  }

  @Test
  void liveFlowParsesSpeedsCachesAndIncludesFreshness() throws Exception {
    AtomicInteger hits = new AtomicInteger();
    HttpServer srv = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
    srv.createContext("/traffic/services/4/flowSegmentData/absolute/12/json", ex -> {
      hits.incrementAndGet();
      String q = ex.getRequestURI().getQuery();
      assertTrue(q.contains("point=13.16558,77.31517"));
      assertTrue(q.contains("unit=KMPH"));
      assertTrue(q.contains("key=dummy-test-key"));
      byte[] body = ("{\"flowSegmentData\":{\"frc\":\"FRC1\",\"currentSpeed\":64,\"freeFlowSpeed\":80,\"confidence\":0.95}}")
          .getBytes(StandardCharsets.UTF_8);
      ex.getResponseHeaders().add("Content-Type", "application/json");
      ex.sendResponseHeaders(200, body.length);
      try (OutputStream os = ex.getResponseBody()) { os.write(body); }
    });
    srv.start();
    try {
      String base = "http://127.0.0.1:" + srv.getAddress().getPort();
      var svc = new TomTomService(props("dummy-test-key", base));

      Map<String, Object> first = svc.flow();
      assertEquals(true, first.get("available"));
      assertEquals("TomTom Traffic Flow API (Flow Segment Data)", first.get("provider"));
      assertEquals(64.0, first.get("currentSpeed"));
      assertEquals(80.0, first.get("freeFlowSpeed"));
      assertEquals(0.95, first.get("confidence"));
      assertEquals("FRC1", first.get("frc"));
      assertEquals(false, first.get("cached"));
      assertEquals(300L, first.get("cacheTtlS"));
      assertNotNull(first.get("fetchedAt"));
      assertFalse(first.toString().contains("dummy-test-key"), "API key must never be exposed in response");

      Map<String, Object> second = svc.flow();
      assertEquals(true, second.get("available"));
      assertEquals(true, second.get("cached"));
      assertEquals(1, hits.get(), "Second request within 5-min TTL must be served from in-memory cache");
    } finally {
      srv.stop(0);
    }
  }
}
