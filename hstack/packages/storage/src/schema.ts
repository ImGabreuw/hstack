// Current telemetry schema. Applied idempotently on every open: personal-use state, so no versioned migrations.
export const telemetrySchema = `
CREATE TABLE IF NOT EXISTS telemetry_sessions (
  session_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS model_requests (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL, turn_id TEXT, model TEXT,
  effort TEXT, query_source TEXT, skill_id TEXT, agent_id TEXT, status TEXT,
  input_tokens INTEGER, output_tokens INTEGER, cache_creation_tokens INTEGER,
  cache_read_tokens INTEGER, duration_ms INTEGER, recorded_at INTEGER NOT NULL,
  app_version TEXT
);
CREATE INDEX IF NOT EXISTS model_requests_session ON model_requests(session_id, recorded_at);
CREATE INDEX IF NOT EXISTS model_requests_time ON model_requests(recorded_at);
CREATE TABLE IF NOT EXISTS telemetry_events (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL, turn_id TEXT, kind TEXT NOT NULL,
  component TEXT, status TEXT, detail TEXT, fingerprint TEXT, request_id TEXT,
  duration_ms INTEGER, recorded_at INTEGER NOT NULL, app_version TEXT
);
CREATE INDEX IF NOT EXISTS telemetry_events_session ON telemetry_events(session_id, recorded_at);
CREATE INDEX IF NOT EXISTS telemetry_events_time ON telemetry_events(recorded_at);
CREATE TABLE IF NOT EXISTS metric_points (
  id TEXT PRIMARY KEY, metric TEXT NOT NULL, dimension TEXT, session_id TEXT,
  model TEXT, query_source TEXT, effort TEXT, app_version TEXT,
  start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL, value REAL NOT NULL,
  received_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS metric_points_metric_time ON metric_points(metric, end_ms);
CREATE TABLE IF NOT EXISTS quota_samples (
  profile TEXT NOT NULL, window TEXT NOT NULL, used_percentage REAL NOT NULL,
  resets_at INTEGER NOT NULL, observed_at INTEGER NOT NULL,
  PRIMARY KEY (profile, window, observed_at)
);
CREATE TABLE IF NOT EXISTS context_samples (
  session_id TEXT NOT NULL, observed_at INTEGER NOT NULL, model TEXT,
  used_percentage REAL, window_size INTEGER, total_input_tokens INTEGER,
  cache_read_tokens INTEGER, cache_creation_tokens INTEGER,
  PRIMARY KEY (session_id, observed_at)
);
CREATE VIEW IF NOT EXISTS observed_requests AS
  SELECT r.*, s.project_id FROM model_requests r LEFT JOIN telemetry_sessions s USING(session_id);
`;
