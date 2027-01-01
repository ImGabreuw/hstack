-- Proposed telemetry.sqlite schema. Rationale: data-architecture.md. Column semantics and queries: data-model.md.
-- Prefixes: source_ (records as collected), usage_ (what happened, one row per fact), report_ (summaries for the Explorer),
-- processing_ (control of the work between them).
-- Times are epoch milliseconds in UTC. Days are 'YYYY-MM-DD' in the machine's local time zone.
-- Token columns are NULL when the source did not report them. NULL never means zero.

PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------- processing_

CREATE TABLE processing_run (
  run_id INTEGER PRIMARY KEY,
  transform_version INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  status TEXT NOT NULL CHECK (status IN ('running', 'ok', 'failed')),
  sessions_rebuilt INTEGER NOT NULL DEFAULT 0,
  error TEXT
) STRICT;

-- Work queue. Ingestion upserts a row in the same transaction that writes source_ rows.
CREATE TABLE processing_queue (
  session_id TEXT PRIMARY KEY,
  marked_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT
) STRICT;

-- ---------------------------------------------------------------- source_

CREATE TABLE source_otel_resource (
  resource_id INTEGER PRIMARY KEY,
  resource_hash TEXT NOT NULL UNIQUE,
  payload TEXT NOT NULL CHECK (json_valid(payload))
) STRICT;

-- One log record or one metric data point, as received, minus account identity attributes.
CREATE TABLE source_otel_record (
  record_id INTEGER PRIMARY KEY,
  record_hash TEXT NOT NULL UNIQUE,
  resource_id INTEGER NOT NULL REFERENCES source_otel_resource(resource_id),
  signal TEXT NOT NULL CHECK (signal IN ('log', 'metric')),
  name TEXT NOT NULL,
  session_id TEXT,
  occurred_at INTEGER,
  received_at INTEGER NOT NULL,
  payload TEXT NOT NULL CHECK (json_valid(payload))
) STRICT;
CREATE INDEX source_otel_record_session ON source_otel_record(session_id, occurred_at);
CREATE INDEX source_otel_record_received ON source_otel_record(received_at);

-- generation increases when the file shrinks or its already-read prefix changes.
CREATE TABLE source_transcript_file (
  file_id INTEGER PRIMARY KEY,
  path TEXT NOT NULL,
  generation INTEGER NOT NULL DEFAULT 1,
  kind TEXT NOT NULL CHECK (kind IN ('session', 'subagent', 'subagent_meta')),
  session_id TEXT NOT NULL,
  agent_id TEXT,
  byte_offset INTEGER NOT NULL DEFAULT 0,
  prefix_hash TEXT,
  first_seen_at INTEGER NOT NULL,
  last_read_at INTEGER NOT NULL,
  UNIQUE (path, generation)
) STRICT;
CREATE INDEX source_transcript_file_session ON source_transcript_file(session_id);

-- One complete JSONL line. payload is the line without account keys, gzip-compressed.
CREATE TABLE source_transcript_line (
  file_id INTEGER NOT NULL REFERENCES source_transcript_file(file_id) ON DELETE CASCADE,
  byte_offset INTEGER NOT NULL,
  line_type TEXT NOT NULL,
  entry_uuid TEXT,
  occurred_at INTEGER,
  ingested_at INTEGER NOT NULL,
  payload_bytes INTEGER NOT NULL,
  payload BLOB NOT NULL,
  PRIMARY KEY (file_id, byte_offset)
) STRICT, WITHOUT ROWID;

-- ---------------------------------------------------------------- usage_: where the work happened

CREATE TABLE usage_project (
  project_id INTEGER PRIMARY KEY,
  root_path TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL
) STRICT;

CREATE TABLE usage_session (
  session_id TEXT PRIMARY KEY,
  project_id INTEGER REFERENCES usage_project(project_id),
  title TEXT,
  entrypoint TEXT,
  app_version TEXT,
  forked_from_session_id TEXT,
  started_at INTEGER NOT NULL,
  last_activity_at INTEGER NOT NULL,
  has_otel INTEGER NOT NULL DEFAULT 0 CHECK (has_otel IN (0, 1)),
  has_transcript INTEGER NOT NULL DEFAULT 0 CHECK (has_transcript IN (0, 1)),
  source_purged_at INTEGER,
  transform_version INTEGER NOT NULL
) STRICT;
CREATE INDEX usage_session_project ON usage_session(project_id, last_activity_at);
CREATE INDEX usage_session_activity ON usage_session(last_activity_at);

-- A thread owns one context window: the main conversation or one subagent run.
CREATE TABLE usage_thread (
  thread_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES usage_session(session_id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('main', 'subagent')),
  parent_thread_id TEXT REFERENCES usage_thread(thread_id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  spawn_tool_use_id TEXT,
  agent_component_id INTEGER REFERENCES usage_component(component_id),
  spawn_depth INTEGER NOT NULL DEFAULT 0,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  CHECK ((kind = 'main') = (spawn_depth = 0))
) STRICT;
CREATE INDEX usage_thread_session ON usage_thread(session_id);
CREATE INDEX usage_thread_parent ON usage_thread(parent_thread_id);
CREATE INDEX usage_thread_agent ON usage_thread(agent_component_id);

-- One prompt and everything it caused. prompt_id is the OTel prompt.id and the transcript promptId.
-- Subagent work carries the prompt_id of the prompt that started it.
CREATE TABLE usage_prompt (
  prompt_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES usage_session(session_id) ON DELETE CASCADE,
  prompt_seq INTEGER NOT NULL,
  prompt_source TEXT,
  command_name TEXT,
  prompt_chars INTEGER,
  permission_mode TEXT,
  git_branch TEXT,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  UNIQUE (session_id, prompt_seq)
) STRICT;
CREATE INDEX usage_prompt_time ON usage_prompt(started_at);

-- ---------------------------------------------------------------- usage_: components (skills, rules, agents, and others)

CREATE TABLE usage_component (
  component_id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('skill', 'command', 'rule', 'memory', 'agent', 'hook', 'tool', 'mcp_server')),
  name TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'unknown',
  plugin TEXT,
  path TEXT,
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  UNIQUE (kind, name, origin)
) STRICT;

-- The model was told that the component exists: its name and description were in the context window.
-- Listed is not loaded and not invoked. Skills, agents, tools and MCP servers are listed. Rules are not: they load directly.
CREATE TABLE usage_component_listing (
  thread_id TEXT NOT NULL REFERENCES usage_thread(thread_id) ON DELETE CASCADE,
  component_id INTEGER NOT NULL REFERENCES usage_component(component_id),
  listing_chars INTEGER,
  listed_at INTEGER NOT NULL,
  PRIMARY KEY (thread_id, component_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX usage_component_listing_component ON usage_component_listing(component_id, listed_at);

-- ---------------------------------------------------------------- usage_: activity

-- One API request. Reconciles the OTel api_request event with the transcript's assistant lines.
CREATE TABLE usage_request (
  request_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES usage_session(session_id) ON DELETE CASCADE,
  thread_id TEXT REFERENCES usage_thread(thread_id) ON DELETE CASCADE,
  prompt_id TEXT REFERENCES usage_prompt(prompt_id) ON DELETE SET NULL,
  thread_seq INTEGER,
  message_id TEXT,
  model TEXT,
  effort TEXT,
  query_source TEXT,
  query_class TEXT NOT NULL CHECK (query_class IN ('main', 'subagent', 'auxiliary', 'unknown')),
  -- Null unless the OTel api_request carries skill.name. The Claude Code build in use does not send it.
  skill_component_id INTEGER REFERENCES usage_component(component_id),
  input_tokens INTEGER,
  output_tokens INTEGER,
  cache_read_tokens INTEGER,
  cache_write_tokens INTEGER,
  cache_write_5m_tokens INTEGER,
  cache_write_1h_tokens INTEGER,
  context_tokens INTEGER GENERATED ALWAYS AS (input_tokens + cache_read_tokens + cache_write_tokens) STORED,
  context_growth_tokens INTEGER,
  duration_ms INTEGER,
  ttft_ms INTEGER,
  stop_reason TEXT,
  status TEXT,
  occurred_at INTEGER NOT NULL,
  from_otel INTEGER NOT NULL CHECK (from_otel IN (0, 1)),
  from_transcript INTEGER NOT NULL CHECK (from_transcript IN (0, 1)),
  CHECK (from_otel + from_transcript > 0),
  CHECK ((thread_id IS NULL) = (thread_seq IS NULL)),
  UNIQUE (thread_id, thread_seq)
) STRICT;
CREATE INDEX usage_request_session ON usage_request(session_id, occurred_at);
CREATE INDEX usage_request_prompt ON usage_request(prompt_id);
CREATE INDEX usage_request_time ON usage_request(occurred_at);

CREATE TABLE usage_tool_call (
  tool_use_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES usage_session(session_id) ON DELETE CASCADE,
  thread_id TEXT REFERENCES usage_thread(thread_id) ON DELETE CASCADE,
  prompt_id TEXT REFERENCES usage_prompt(prompt_id) ON DELETE SET NULL,
  request_id TEXT REFERENCES usage_request(request_id) ON DELETE SET NULL,
  tool_component_id INTEGER NOT NULL REFERENCES usage_component(component_id),
  mcp_server_component_id INTEGER REFERENCES usage_component(component_id),
  command_head TEXT,
  input_chars INTEGER,
  result_chars INTEGER,
  duration_ms INTEGER,
  outcome TEXT NOT NULL CHECK (outcome IN ('success', 'failure', 'rejected', 'unknown')),
  error_type TEXT,
  decision_source TEXT,
  occurred_at INTEGER NOT NULL
) STRICT;
CREATE INDEX usage_tool_call_session ON usage_tool_call(session_id, occurred_at);
CREATE INDEX usage_tool_call_thread ON usage_tool_call(thread_id);
CREATE INDEX usage_tool_call_prompt ON usage_tool_call(prompt_id);
CREATE INDEX usage_tool_call_request ON usage_tool_call(request_id);
CREATE INDEX usage_tool_call_tool ON usage_tool_call(tool_component_id, occurred_at);

CREATE TABLE usage_resource (
  resource_id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('file', 'url_host')),
  locator TEXT NOT NULL,
  project_id INTEGER REFERENCES usage_project(project_id),
  extension TEXT,
  UNIQUE (kind, locator)
) STRICT;

-- Bridge: a tool call can touch several resources, and a resource many calls.
CREATE TABLE usage_tool_call_resource (
  tool_use_id TEXT NOT NULL REFERENCES usage_tool_call(tool_use_id) ON DELETE CASCADE,
  resource_id INTEGER NOT NULL REFERENCES usage_resource(resource_id),
  access TEXT NOT NULL CHECK (access IN ('read', 'write', 'search', 'fetch')),
  range_start INTEGER,
  range_length INTEGER,
  PRIMARY KEY (tool_use_id, resource_id, access)
) STRICT, WITHOUT ROWID;
CREATE INDEX usage_tool_call_resource_resource ON usage_tool_call_resource(resource_id);

-- One use of a skill, command or agent, started by you, by the model, or by another skill.
CREATE TABLE usage_component_invocation (
  invocation_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES usage_session(session_id) ON DELETE CASCADE,
  thread_id TEXT REFERENCES usage_thread(thread_id) ON DELETE CASCADE,
  prompt_id TEXT REFERENCES usage_prompt(prompt_id) ON DELETE SET NULL,
  component_id INTEGER NOT NULL REFERENCES usage_component(component_id),
  tool_use_id TEXT REFERENCES usage_tool_call(tool_use_id) ON DELETE SET NULL,
  invoked_by TEXT NOT NULL CHECK (invoked_by IN ('user', 'model', 'skill', 'unknown')),
  occurred_at INTEGER NOT NULL
) STRICT;
CREATE INDEX usage_component_invocation_component ON usage_component_invocation(component_id, occurred_at);
CREATE INDEX usage_component_invocation_session ON usage_component_invocation(session_id);
CREATE INDEX usage_component_invocation_prompt ON usage_component_invocation(prompt_id);

-- One execution of all hooks matching an event. OTel does not break the timing down by command.
CREATE TABLE usage_hook_run (
  hook_run_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES usage_session(session_id) ON DELETE CASCADE,
  prompt_id TEXT REFERENCES usage_prompt(prompt_id) ON DELETE SET NULL,
  component_id INTEGER NOT NULL REFERENCES usage_component(component_id),
  hook_event TEXT NOT NULL,
  hook_count INTEGER,
  blocking_count INTEGER,
  error_count INTEGER,
  duration_ms INTEGER,
  occurred_at INTEGER NOT NULL
) STRICT;
CREATE INDEX usage_hook_run_session ON usage_hook_run(session_id, occurred_at);
CREATE INDEX usage_hook_run_component ON usage_hook_run(component_id, occurred_at);
CREATE INDEX usage_hook_run_prompt ON usage_hook_run(prompt_id);

CREATE TABLE usage_api_error (
  error_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES usage_session(session_id) ON DELETE CASCADE,
  prompt_id TEXT REFERENCES usage_prompt(prompt_id) ON DELETE SET NULL,
  request_id TEXT,
  model TEXT,
  status_code TEXT,
  retries_exhausted INTEGER NOT NULL DEFAULT 0 CHECK (retries_exhausted IN (0, 1)),
  duration_ms INTEGER,
  occurred_at INTEGER NOT NULL
) STRICT;
CREATE INDEX usage_api_error_session ON usage_api_error(session_id, occurred_at);
CREATE INDEX usage_api_error_prompt ON usage_api_error(prompt_id);

-- ---------------------------------------------------------------- usage_: context window

CREATE TABLE usage_compaction (
  compaction_id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES usage_thread(thread_id) ON DELETE CASCADE,
  prompt_id TEXT REFERENCES usage_prompt(prompt_id) ON DELETE SET NULL,
  trigger TEXT NOT NULL CHECK (trigger IN ('auto', 'manual', 'unknown')),
  -- First thread_seq after the compaction. NULL when no request followed it.
  next_thread_seq INTEGER,
  pre_tokens INTEGER,
  post_tokens INTEGER,
  duration_ms INTEGER,
  success INTEGER CHECK (success IN (0, 1)),
  occurred_at INTEGER NOT NULL
) STRICT;
CREATE INDEX usage_compaction_thread ON usage_compaction(thread_id);
CREATE INDEX usage_compaction_prompt ON usage_compaction(prompt_id);

-- One block that entered a context window, and how long it stayed there.
CREATE TABLE usage_context_item (
  item_id INTEGER PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES usage_thread(thread_id) ON DELETE CASCADE,
  prompt_id TEXT REFERENCES usage_prompt(prompt_id) ON DELETE SET NULL,
  category TEXT NOT NULL CHECK (category IN (
    'system_prompt', 'tool_schema', 'skill_listing', 'agent_listing', 'mcp_instructions', 'rule', 'memory',
    'skill_body', 'hook_context', 'user_prompt', 'model_output', 'tool_input', 'tool_result', 'file_attachment',
    'compact_summary', 'system_reminder', 'unattributed')),
  component_id INTEGER REFERENCES usage_component(component_id),
  -- Same component with a new hash means that its content changed. The content itself is not stored.
  content_hash TEXT,
  tool_use_id TEXT REFERENCES usage_tool_call(tool_use_id) ON DELETE SET NULL,
  chars INTEGER,
  -- Share of the measured context growth of the entry request. Not a tokenizer count.
  attributed_tokens INTEGER NOT NULL,
  first_thread_seq INTEGER NOT NULL,
  last_thread_seq INTEGER NOT NULL,
  requests_resident INTEGER GENERATED ALWAYS AS (last_thread_seq - first_thread_seq + 1) VIRTUAL,
  carried_tokens INTEGER GENERATED ALWAYS AS (attributed_tokens * (last_thread_seq - first_thread_seq + 1)) VIRTUAL,
  FOREIGN KEY (thread_id, first_thread_seq) REFERENCES usage_request(thread_id, thread_seq) ON DELETE CASCADE,
  CHECK (last_thread_seq >= first_thread_seq)
) STRICT;
CREATE INDEX usage_context_item_thread ON usage_context_item(thread_id, first_thread_seq);
CREATE INDEX usage_context_item_component ON usage_context_item(component_id);
CREATE INDEX usage_context_item_tool ON usage_context_item(tool_use_id);
CREATE INDEX usage_context_item_prompt ON usage_context_item(prompt_id);

-- Independent account-wide control totals. Not joined to requests. Used only to reconcile and for active time.
CREATE TABLE usage_metric_point (
  point_id TEXT PRIMARY KEY,
  metric TEXT NOT NULL,
  dimension TEXT,
  session_id TEXT,
  model TEXT,
  query_class TEXT,
  start_at INTEGER NOT NULL,
  end_at INTEGER NOT NULL,
  value REAL NOT NULL
) STRICT;
CREATE INDEX usage_metric_point_metric ON usage_metric_point(metric, end_at);
CREATE INDEX usage_metric_point_session ON usage_metric_point(session_id);

-- ---------------------------------------------------------------- report_: summaries for the Explorer
-- report_ rows can always be deleted and rebuilt from usage_. They hold no information of their own.

CREATE TABLE report_prompt (
  prompt_id TEXT PRIMARY KEY REFERENCES usage_prompt(prompt_id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES usage_session(session_id) ON DELETE CASCADE,
  project_id INTEGER REFERENCES usage_project(project_id),
  day TEXT NOT NULL,
  activity_kind TEXT NOT NULL CHECK (activity_kind IN (
    'plan', 'implement', 'debug', 'review', 'explore', 'research', 'docs', 'operate', 'chat')),
  main_extension TEXT,
  requests INTEGER NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  cache_read_tokens INTEGER NOT NULL,
  cache_write_tokens INTEGER NOT NULL,
  subagent_tokens INTEGER NOT NULL,
  auxiliary_tokens INTEGER NOT NULL,
  context_start_tokens INTEGER,
  context_end_tokens INTEGER,
  tool_calls INTEGER NOT NULL,
  tool_failures INTEGER NOT NULL,
  tool_result_chars INTEGER NOT NULL,
  skills_invoked INTEGER NOT NULL,
  agents_spawned INTEGER NOT NULL,
  compactions INTEGER NOT NULL,
  duration_ms INTEGER
) STRICT;
CREATE INDEX report_prompt_day ON report_prompt(day, project_id);
CREATE INDEX report_prompt_session ON report_prompt(session_id);

CREATE TABLE report_session (
  session_id TEXT PRIMARY KEY REFERENCES usage_session(session_id) ON DELETE CASCADE,
  project_id INTEGER REFERENCES usage_project(project_id),
  day TEXT NOT NULL,
  main_activity_kind TEXT,
  prompts INTEGER NOT NULL,
  requests INTEGER NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  cache_read_tokens INTEGER NOT NULL,
  cache_write_tokens INTEGER NOT NULL,
  baseline_context_tokens INTEGER,
  peak_context_tokens INTEGER,
  compactions INTEGER NOT NULL,
  incomplete_requests INTEGER NOT NULL,
  active_ms INTEGER
) STRICT;
CREATE INDEX report_session_day ON report_session(day, project_id);

-- project_id 0 means unknown, so the key stays unique without NULLs.
CREATE TABLE report_usage_daily (
  day TEXT NOT NULL,
  project_id INTEGER NOT NULL,
  model TEXT NOT NULL,
  effort TEXT NOT NULL,
  query_class TEXT NOT NULL,
  query_source TEXT NOT NULL,
  requests INTEGER NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  cache_read_tokens INTEGER NOT NULL,
  cache_write_tokens INTEGER NOT NULL,
  incomplete_requests INTEGER NOT NULL,
  PRIMARY KEY (day, project_id, model, effort, query_class, query_source)
) STRICT, WITHOUT ROWID;

-- Answers "which skill, rule or agent do I use, where, for what, and how many tokens does it use".
CREATE TABLE report_component_daily (
  day TEXT NOT NULL,
  project_id INTEGER NOT NULL,
  activity_kind TEXT NOT NULL,
  component_id INTEGER NOT NULL REFERENCES usage_component(component_id),
  sessions_listed INTEGER NOT NULL,
  sessions_loaded INTEGER NOT NULL,
  sessions_invoked INTEGER NOT NULL,
  invocations_by_user INTEGER NOT NULL,
  invocations_by_model INTEGER NOT NULL,
  context_tokens INTEGER NOT NULL,
  carried_tokens INTEGER NOT NULL,
  PRIMARY KEY (day, project_id, activity_kind, component_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX report_component_daily_component ON report_component_daily(component_id, day);

-- Answers "what fills my context window".
CREATE TABLE report_context_daily (
  day TEXT NOT NULL,
  project_id INTEGER NOT NULL,
  thread_kind TEXT NOT NULL,
  category TEXT NOT NULL,
  items INTEGER NOT NULL,
  attributed_tokens INTEGER NOT NULL,
  carried_tokens INTEGER NOT NULL,
  PRIMARY KEY (day, project_id, thread_kind, category)
) STRICT, WITHOUT ROWID;

-- One optimization opportunity with its evidence. estimated_tokens is an upper bound, not a promised saving.
CREATE TABLE report_finding (
  finding_id TEXT PRIMARY KEY,
  detector TEXT NOT NULL,
  detector_version INTEGER NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('session', 'component', 'project', 'account')),
  session_id TEXT REFERENCES usage_session(session_id) ON DELETE CASCADE,
  component_id INTEGER REFERENCES usage_component(component_id),
  project_id INTEGER REFERENCES usage_project(project_id),
  window_start INTEGER NOT NULL,
  window_end INTEGER NOT NULL,
  occurrences INTEGER NOT NULL,
  estimated_tokens INTEGER,
  evidence TEXT NOT NULL CHECK (json_valid(evidence)),
  computed_at INTEGER NOT NULL
) STRICT;
CREATE INDEX report_finding_rank ON report_finding(detector, estimated_tokens DESC);
CREATE INDEX report_finding_session ON report_finding(session_id);

-- Compares the two token sources. A persistent gap means a collection fault, not a usage change.
CREATE VIEW report_reconciliation AS
WITH requests AS (
  SELECT session_id,
    SUM(COALESCE(input_tokens, 0) + COALESCE(output_tokens, 0)
      + COALESCE(cache_read_tokens, 0) + COALESCE(cache_write_tokens, 0)) AS request_tokens,
    SUM(from_otel = 1 AND from_transcript = 1) AS in_both,
    SUM(from_otel = 1 AND from_transcript = 0) AS otel_only,
    SUM(from_otel = 0 AND from_transcript = 1) AS transcript_only
  FROM usage_request GROUP BY session_id
), metrics AS (
  SELECT session_id, CAST(SUM(value) AS INTEGER) AS metric_tokens
  FROM usage_metric_point
  WHERE metric = 'claude_code.token.usage' AND session_id IS NOT NULL
  GROUP BY session_id
)
SELECT r.session_id, r.request_tokens, m.metric_tokens,
  r.request_tokens - m.metric_tokens AS gap_tokens,
  r.in_both, r.otel_only, r.transcript_only
FROM requests r LEFT JOIN metrics m USING (session_id);
