package org.truckshield.server.ingest;

import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.annotation.PostConstruct;
import jakarta.annotation.PreDestroy;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import org.eclipse.paho.client.mqttv3.IMqttDeliveryToken;
import org.eclipse.paho.client.mqttv3.MqttCallbackExtended;
import org.eclipse.paho.client.mqttv3.MqttClient;
import org.eclipse.paho.client.mqttv3.MqttConnectOptions;
import org.eclipse.paho.client.mqttv3.MqttMessage;
import org.eclipse.paho.client.mqttv3.persist.MemoryPersistence;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.truckshield.server.config.TsProperties;

/**
 * MQTT ingest. ISOLATION: the server subscribes ONLY to cloud topics (v1/...) and the clock.
 * It never subscribes to observer instrumentation (obs/#), simulated radio (radio/#), ground truth
 * (sim/truth) or phone bridges (bridge/#), so patrol can only ever see legitimately uploaded reports.
 */
@Component
public class MqttIngest implements MqttCallbackExtended {
  public static final List<String> SUBSCRIPTIONS = List.of("v1/trucks/+/status", "v1/trucks/+/heartbeat", "v1/mule/+", "v1/sms/+");
  public static final String CLOCK_TOPIC = "sim/clock";
  private static final Logger log = LoggerFactory.getLogger(MqttIngest.class);
  private final TsProperties props;
  private final IngestService ingest;
  private final ScenarioClock clock;
  private final ObjectMapper mapper = new ObjectMapper();
  private final ScheduledExecutorService exec = Executors.newSingleThreadScheduledExecutor();
  private MqttClient client;
  private volatile boolean connected;

  public MqttIngest(TsProperties props, IngestService ingest, ScenarioClock clock) {
    this.props = props;
    this.ingest = ingest;
    this.clock = clock;
  }

  @PostConstruct
  void start() {
    exec.execute(this::connectLoop);
  }

  private void connectLoop() {
    try {
      if (client == null) {
        client = new MqttClient(props.mqtt().url(), props.mqtt().clientId(), new MemoryPersistence());
        client.setCallback(this);
      }
      MqttConnectOptions o = new MqttConnectOptions();
      o.setCleanSession(false);        // persistent session: broker queues QoS1 uploads during server downtime
      o.setAutomaticReconnect(true);
      o.setConnectionTimeout(5);
      client.connect(o);
    } catch (Exception e) {
      log.warn("MQTT connect failed ({}), retrying in 3 s", e.getMessage());
      exec.schedule(this::connectLoop, 3, TimeUnit.SECONDS);
    }
  }

  @Override
  public void connectComplete(boolean reconnect, String uri) {
    try {
      for (String t : SUBSCRIPTIONS) client.subscribe(t, 1);
      client.subscribe(CLOCK_TOPIC, 0);
      connected = true;
      log.info("MQTT connected to {} (reconnect={}), subscribed {}", uri, reconnect, SUBSCRIPTIONS);
    } catch (Exception e) {
      log.error("subscribe failed", e);
    }
  }

  @Override
  public void connectionLost(Throwable cause) {
    connected = false;
    log.warn("MQTT connection lost: {}", cause.getMessage());
  }

  @Override
  public void messageArrived(String topic, MqttMessage message) {
    String payload = new String(message.getPayload(), StandardCharsets.UTF_8);
    if (CLOCK_TOPIC.equals(topic)) {
      try {
        var j = mapper.readTree(payload);
        clock.update(j.path("t").asLong(), j.path("speed").asDouble(1));
      } catch (Exception ignored) { }
      return;
    }
    ingest.handle(topic, payload);
  }

  @Override
  public void deliveryComplete(IMqttDeliveryToken token) { }

  public boolean isConnected() { return connected; }

  @PreDestroy
  void stop() {
    exec.shutdownNow();
    try { if (client != null && client.isConnected()) client.disconnect(); } catch (Exception ignored) { }
  }
}
