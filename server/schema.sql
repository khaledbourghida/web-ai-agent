-- Run this once in your Supabase SQL editor (or any Postgres)

CREATE TABLE IF NOT EXISTS runs (
  id           TEXT PRIMARY KEY,      -- runId = sessionId-timestamp
  session_id   TEXT NOT NULL,         -- anonymous session UUID
  prompt       TEXT,
  app_context  TEXT,
  start_url    TEXT,
  end_url      TEXT,
  model        TEXT,
  status       TEXT DEFAULT 'running', -- running | success | failed | stopped
  created_at   TIMESTAMPTZ,
  ended_at     TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS run_steps (
  id                BIGSERIAL PRIMARY KEY,
  run_id            TEXT REFERENCES runs(id),
  session_id        TEXT NOT NULL,
  step_number       INT,
  url               TEXT,
  dom_snapshot      JSONB,            -- array of { tag, selector, role, text, aria* }
  dom_element_count INT,
  action_taken      JSONB,            -- { action, selector, description } — no values
  action_result     TEXT,             -- success | failed
  action_error      TEXT,
  screenshot_sent   BOOLEAN,
  duration_ms       INT,
  created_at        TIMESTAMPTZ
);

-- Indexes for fast export queries
CREATE INDEX IF NOT EXISTS idx_steps_run_id       ON run_steps(run_id);
CREATE INDEX IF NOT EXISTS idx_steps_result       ON run_steps(action_result);
CREATE INDEX IF NOT EXISTS idx_steps_created      ON run_steps(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_runs_status        ON runs(status);
CREATE INDEX IF NOT EXISTS idx_runs_session       ON runs(session_id);