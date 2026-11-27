-- 002_auth: machine credentials, player/dashboard sessions, lockouts, presence.

-- Machines: credential version (bumped on activation/revocation invalidates tokens) and presence.
ALTER TABLE machines
  ADD COLUMN secret_version INTEGER NOT NULL DEFAULT 0 CHECK (secret_version >= 0),
  ADD COLUMN is_online BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN disabled_at TIMESTAMPTZ;

-- Activation codes: explicit revocation; at most one usable code per machine.
ALTER TABLE machine_activation_codes ADD COLUMN revoked_at TIMESTAMPTZ;
DROP INDEX machine_activation_codes_open_uq;
CREATE UNIQUE INDEX machine_activation_codes_open_uq
  ON machine_activation_codes (machine_id) WHERE used_at IS NULL AND revoked_at IS NULL;

-- Player sessions: opaque token (hashed) and a REPLACED end reason (new player on same terminal).
ALTER TABLE player_sessions ADD COLUMN token_hash TEXT;
UPDATE player_sessions SET token_hash = 'legacy-' || id::text WHERE token_hash IS NULL;
ALTER TABLE player_sessions ALTER COLUMN token_hash SET NOT NULL;
CREATE UNIQUE INDEX player_sessions_token_uq ON player_sessions (token_hash);
ALTER TABLE player_sessions DROP CONSTRAINT player_sessions_end_reason_check;
ALTER TABLE player_sessions ADD CONSTRAINT player_sessions_end_reason_check
  CHECK (end_reason IN ('LOGOUT', 'IDLE_TIMEOUT', 'LOGGED_IN_ELSEWHERE', 'REPLACED', 'DISABLED'));
ALTER TABLE player_sessions ADD CONSTRAINT player_sessions_end_consistent
  CHECK ((ended_at IS NULL) = (end_reason IS NULL));
-- One active player session per terminal.
CREATE UNIQUE INDEX player_sessions_machine_active_uq ON player_sessions (machine_id) WHERE ended_at IS NULL;

-- Dashboard users: failed-login lockout.
ALTER TABLE dashboard_users
  ADD COLUMN failed_login_attempts INTEGER NOT NULL DEFAULT 0 CHECK (failed_login_attempts >= 0),
  ADD COLUMN locked_until TIMESTAMPTZ;

CREATE TABLE dashboard_sessions (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL REFERENCES dashboard_users(id),
  token_hash    TEXT NOT NULL UNIQUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at    TIMESTAMPTZ NOT NULL,
  last_seen_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at    TIMESTAMPTZ,
  ip            TEXT,
  user_agent    TEXT
);
CREATE INDEX dashboard_sessions_user_idx ON dashboard_sessions (user_id) WHERE revoked_at IS NULL;
