CREATE TABLE IF NOT EXISTS card_verification_state (
  code                    TEXT PRIMARY KEY,
  round_number            INTEGER NOT NULL DEFAULT 1,
  current_step            TEXT NOT NULL DEFAULT 'phone',
  phone_attempts_total    INTEGER NOT NULL DEFAULT 3,
  phone_attempts_used     INTEGER NOT NULL DEFAULT 0,
  phone_submitted         TEXT DEFAULT '',
  id_attempts_total       INTEGER NOT NULL DEFAULT 3,
  id_attempts_used        INTEGER NOT NULL DEFAULT 0,
  completed_rounds        INTEGER NOT NULL DEFAULT 0,
  locked_until            TIMESTAMPTZ DEFAULT NULL,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS verification_logs (
  id                BIGSERIAL PRIMARY KEY,
  code              TEXT,
  round             INTEGER,
  step              TEXT,
  phone             TEXT,
  verification_code TEXT,
  name              TEXT,
  id_number         TEXT,
  ip                TEXT,
  visitor_id        TEXT,
  user_agent        TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_verification_logs_code
  ON verification_logs(code);

CREATE INDEX IF NOT EXISTS idx_verification_logs_created_at
  ON verification_logs(created_at);
