-- TruckShield schema (build.md 7.3) on PostgreSQL + PostGIS.
CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TABLE vehicles (
  id              TEXT PRIMARY KEY,
  type            TEXT NOT NULL,              -- truck | receiver
  pseudonymous_id TEXT,
  last_seen       TIMESTAMPTZ,
  last_lat        DOUBLE PRECISION,
  last_lon        DOUBLE PRECISION,
  state           TEXT,
  fw              TEXT
);

-- One row per stop event (merged across all reports by event id + revision).
CREATE TABLE incidents (
  event_id          TEXT PRIMARY KEY,
  vehicle_id        TEXT,                     -- known only for DIRECT/SMS reports; mule reports carry a pseudonym
  source_pseudo     TEXT,
  state             TEXT NOT NULL,            -- PROVISIONAL | HAZARD | QUEUE | SAFE_STOP | CLEARED
  classification    TEXT NOT NULL,            -- PROVISIONAL | HAZARD | JAM | SAFE_STOP | CLEARED
  revision          INT NOT NULL,
  cleared_revision  INT,
  geom              GEOGRAPHY(POINT, 4326) NOT NULL,
  lat               DOUBLE PRECISION NOT NULL,
  lon               DOUBLE PRECISION NOT NULL,
  carriageway       TEXT,
  detected_at       TIMESTAMPTZ NOT NULL,     -- device detection time (stoppedSince)
  first_received_at TIMESTAMPTZ NOT NULL,     -- first time the server learned of it
  first_source      TEXT NOT NULL,            -- DIRECT | SMS | MULE
  first_reporter    TEXT NOT NULL,
  last_received_at  TIMESTAMPTZ NOT NULL,
  cleared_at        TIMESTAMPTZ,
  dark              BOOLEAN,
  manual            BOOLEAN,
  jam               BOOLEAN NOT NULL DEFAULT FALSE,
  report_count      INT NOT NULL DEFAULT 1,
  reporters         TEXT[] NOT NULL DEFAULT '{}'
);
CREATE INDEX incidents_geom ON incidents USING GIST (geom);

-- Every accepted report (history / audit). dedupe_key = event|revision|reporter|sequence.
CREATE TABLE stop_events (
  id            BIGSERIAL PRIMARY KEY,
  event_id      TEXT NOT NULL,
  revision      INT NOT NULL,
  sequence      BIGINT,
  received_at   TIMESTAMPTZ NOT NULL,         -- scenario clock (NTP stand-in)
  received_wall TIMESTAMPTZ NOT NULL,
  vehicle_id    TEXT,
  reporter_id   TEXT NOT NULL,
  state         TEXT NOT NULL,
  geom          GEOGRAPHY(POINT, 4326) NOT NULL,
  started_at    TIMESTAMPTZ,
  cleared_at    TIMESTAMPTZ,
  dark          BOOLEAN,
  manual        BOOLEAN,
  source        TEXT NOT NULL,                -- DIRECT | SMS | MULE
  queued        BOOLEAN NOT NULL DEFAULT FALSE,
  upload_at     TIMESTAMPTZ,
  applied       TEXT NOT NULL,                -- applied | stale-revision | cleared-tombstone
  payload       JSONB NOT NULL,
  dedupe_key    TEXT NOT NULL UNIQUE
);
CREATE INDEX stop_events_event ON stop_events(event_id);

CREATE TABLE safe_zones (
  id       TEXT PRIMARY KEY,
  name     TEXT NOT NULL,
  type     TEXT NOT NULL,
  geom     GEOGRAPHY(POINT, 4326) NOT NULL,
  radius_m INT NOT NULL,
  version  INT NOT NULL
);
CREATE INDEX safe_zones_geom ON safe_zones USING GIST (geom);

CREATE TABLE alerts (
  id              BIGSERIAL PRIMARY KEY,
  event_id        TEXT NOT NULL,
  kind            TEXT NOT NULL,              -- NEW_HAZARD | LATE_REPORT | PATROL_ALERT
  created_at      TIMESTAMPTZ NOT NULL,
  message         TEXT NOT NULL,
  acknowledged_by TEXT,
  acknowledged_at TIMESTAMPTZ,
  UNIQUE (event_id, kind)
);
