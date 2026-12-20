package org.truckshield.server.config;

import org.springframework.boot.context.properties.ConfigurationProperties;

@ConfigurationProperties(prefix = "truckshield")
public record TsProperties(Mqtt mqtt, String routeJson, int escalationMinutes, int jamRadiusM, Demo demo, Tomtom tomtom) {
  public record Mqtt(String url, String clientId) {}
  public record Demo(boolean admin) {}
  public record Tomtom(String apiKey, String point, String baseUrl) {
    public String effectiveBaseUrl() {
      return (baseUrl == null || baseUrl.isBlank()) ? "https://api.tomtom.com" : baseUrl.replaceAll("/+$", "");
    }
  }
}
