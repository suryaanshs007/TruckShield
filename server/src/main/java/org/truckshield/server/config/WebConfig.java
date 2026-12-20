package org.truckshield.server.config;

import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.config.annotation.CorsRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

/** REST CORS for the local web apps (localhost origins only). */
@Configuration
public class WebConfig implements WebMvcConfigurer {
  static final String[] ORIGINS = {"http://localhost:*", "http://127.0.0.1:*"};

  @Override
  public void addCorsMappings(CorsRegistry r) {
    r.addMapping("/api/**").allowedOriginPatterns(ORIGINS).allowedMethods("GET", "POST", "OPTIONS");
  }
}
