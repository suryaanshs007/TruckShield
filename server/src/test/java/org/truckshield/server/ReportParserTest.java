package org.truckshield.server;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;
import org.truckshield.server.ingest.MqttIngest;
import org.truckshield.server.ingest.ReportParser;

class ReportParserTest {
  @Test void parsesTruckStatus() throws Exception {
    var r = ReportParser.parse("v1/trucks/TRUCK-01/status", """
        {"id":"TRUCK-01","eventId":"a3f9c2e1","revision":2,"sequence":5,"state":"HAZARD","lat":13.18,"lon":77.29,
         "speedKmph":0,"heading":312,"dark":true,"manual":false,"stoppedSince":1797783040,"detectedAtMs":1797783040000,
         "ts":1797783060,"queued":true,"uploadMs":1797783200000,"carriageway":"NB"}""").orElseThrow();
    assertEquals("HAZARD", r.state());
    assertEquals("DIRECT", r.source());
    assertTrue(r.queued());
    assertEquals(1797783200000L, r.uploadAtMs());
  }

  @Test void parsesMule() throws Exception {
    var r = ReportParser.parse("v1/mule/CAR-A", """
        {"receiverId":"CAR-A","eventId":"d3fcba2b","source":"11223344","revision":2,"state":"CONFIRMED","lat":13.18,"lon":77.29,
         "detectedAtMs":1797783040000,"heardAtMs":1797783060500,"uploadMs":1797783180500}""").orElseThrow();
    assertEquals("HAZARD", r.state());
    assertEquals("MULE", r.source());
    assertEquals("CAR-A", r.reporterId());
  }

  @Test void parsesSms() throws Exception {
    var r = ReportParser.parse("v1/sms/TRUCK-01", "{\"text\":\"TS1,TRUCK-01,a3f9c2e1,2,HAZARD,13.18000,77.29000,1797783060\"}").orElseThrow();
    assertEquals("SMS", r.source());
  }

  @Test void rejectsBadPositionsAndIds() {
    assertThrows(ReportParser.ValidationException.class, () -> ReportParser.parse("v1/mule/CAR-A",
        "{\"eventId\":\"d3fcba2b\",\"revision\":1,\"state\":\"CONFIRMED\",\"lat\":51.5,\"lon\":-0.1}"));
    assertThrows(ReportParser.ValidationException.class, () -> ReportParser.parse("v1/mule/car a",
        "{\"eventId\":\"d3fcba2b\",\"revision\":1,\"state\":\"CONFIRMED\",\"lat\":13.1,\"lon\":77.3}"));
    assertThrows(ReportParser.ValidationException.class, () -> ReportParser.parse("obs/CAR-A/radio-rx", "{}"));
  }

  @Test void movingStatusIsIgnored() throws Exception {
    assertTrue(ReportParser.parse("v1/trucks/TRUCK-01/status", "{\"state\":\"MOVING\",\"lat\":13.1,\"lon\":77.3}").isEmpty());
  }

  /** Patrol isolation: the server must never subscribe to observer, radio, truth or bridge streams. */
  @Test void serverSubscribesOnlyToCloudTopics() {
    for (String t : MqttIngest.SUBSCRIPTIONS) assertTrue(t.startsWith("v1/"), t);
    assertEquals("sim/clock", MqttIngest.CLOCK_TOPIC);
    for (String forbidden : new String[] {"obs/", "radio/", "sim/truth", "bridge/", "#"})
      assertTrue(MqttIngest.SUBSCRIPTIONS.stream().noneMatch(s -> s.startsWith(forbidden) || s.equals("#")), forbidden);
  }
}
