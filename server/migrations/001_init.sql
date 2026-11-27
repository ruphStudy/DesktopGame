-- 001_init: Game Zone online foundation schema.
-- Spec: docs/sprint-01-architecture-and-isolation.md §4.8, §6.4, §7.
-- Points are virtual, stored as BIGINT. Money is never stored.

-- ---------- Append-only guard ----------
CREATE OR REPLACE FUNCTION forbid_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

-- ---------- Organisation & users ----------
CREATE TABLE operators (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name        TEXT NOT NULL CHECK (length(trim(name)) > 0),
  active      BOOLEAN NOT NULL DEFAULT true,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Administrators and operator staff (dashboard logins).
CREATE TABLE dashboard_users (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email          TEXT NOT NULL,
  password_hash  TEXT NOT NULL,
  role           TEXT NOT NULL CHECK (role IN ('ADMIN', 'OPERATOR')),
  operator_id    UUID REFERENCES operators(id),
  active         BOOLEAN NOT NULL DEFAULT true,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_login_at  TIMESTAMPTZ,
  CONSTRAINT dashboard_users_operator_scope CHECK (
    (role = 'OPERATOR' AND operator_id IS NOT NULL) OR (role = 'ADMIN' AND operator_id IS NULL)
  )
);
CREATE UNIQUE INDEX dashboard_users_email_uq ON dashboard_users (lower(email));

-- ---------- Machines (terminals) ----------
CREATE TABLE machines (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  machine_code          TEXT NOT NULL UNIQUE,          -- existing license machine ID
  name                  TEXT NOT NULL,
  operator_id           UUID NOT NULL REFERENCES operators(id),
  status                TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'ACTIVE', 'DISABLED')),
  terminal_secret_hash  TEXT,
  activated_at          TIMESTAMPTZ,
  last_seen_at          TIMESTAMPTZ,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT machines_active_has_secret CHECK (status <> 'ACTIVE' OR terminal_secret_hash IS NOT NULL)
);
CREATE INDEX machines_operator_idx ON machines (operator_id);

CREATE TABLE machine_activation_codes (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  machine_id  UUID NOT NULL REFERENCES machines(id),
  code_hash   TEXT NOT NULL,
  expires_at  TIMESTAMPTZ NOT NULL,
  used_at     TIMESTAMPTZ,
  created_by  UUID REFERENCES dashboard_users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- At most one unused code per machine.
CREATE UNIQUE INDEX machine_activation_codes_open_uq ON machine_activation_codes (machine_id) WHERE used_at IS NULL;

-- ---------- Players & wallets (player-keyed; never used by machine accounting) ----------
CREATE TABLE players (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  player_code          TEXT NOT NULL UNIQUE,
  display_name         TEXT NOT NULL,
  operator_id          UUID NOT NULL REFERENCES operators(id),
  pin_hash             TEXT NOT NULL,
  failed_pin_attempts  INTEGER NOT NULL DEFAULT 0 CHECK (failed_pin_attempts >= 0),
  locked_until         TIMESTAMPTZ,
  active               BOOLEAN NOT NULL DEFAULT true,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX players_operator_idx ON players (operator_id);

CREATE TABLE player_sessions (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id     UUID NOT NULL REFERENCES players(id),
  machine_id    UUID NOT NULL REFERENCES machines(id),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at      TIMESTAMPTZ,
  end_reason    TEXT CHECK (end_reason IN ('LOGOUT', 'IDLE_TIMEOUT', 'LOGGED_IN_ELSEWHERE', 'DISABLED'))
);
-- One active session per player.
CREATE UNIQUE INDEX player_sessions_active_uq ON player_sessions (player_id) WHERE ended_at IS NULL;

CREATE TABLE wallet_accounts (
  player_id   UUID PRIMARY KEY REFERENCES players(id),
  balance     BIGINT NOT NULL DEFAULT 0 CHECK (balance >= 0),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------- Configuration & published rules ----------
CREATE TABLE payout_config (
  version     INTEGER PRIMARY KEY CHECK (version > 0),
  config      JSONB NOT NULL,
  is_active   BOOLEAN NOT NULL DEFAULT false,
  note        TEXT,
  created_by  UUID REFERENCES dashboard_users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX payout_config_one_active_uq ON payout_config ((true)) WHERE is_active;

CREATE TABLE result_rules (
  version         INTEGER PRIMARY KEY CHECK (version > 0),
  config_version  INTEGER NOT NULL REFERENCES payout_config(version),
  title           TEXT NOT NULL,
  body            TEXT NOT NULL,
  is_active       BOOLEAN NOT NULL DEFAULT false,
  published_by    UUID REFERENCES dashboard_users(id),
  published_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX result_rules_one_active_uq ON result_rules ((true)) WHERE is_active;

-- ---------- Rounds, bids, results ----------
CREATE TABLE rounds (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  round_number    BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE,
  phase           TEXT NOT NULL DEFAULT 'OPEN'
                  CHECK (phase IN ('OPEN', 'LOCKED', 'RESOLVING', 'SPINNING', 'SETTLED')),
  config_version  INTEGER NOT NULL REFERENCES payout_config(version),
  rule_version    INTEGER NOT NULL REFERENCES result_rules(version),
  opens_at        TIMESTAMPTZ NOT NULL,
  locks_at        TIMESTAMPTZ NOT NULL,
  resolved_at     TIMESTAMPTZ,
  spin_start_at   TIMESTAMPTZ,
  spin_ends_at    TIMESTAMPTZ,
  settled_at      TIMESTAMPTZ,
  winning_number  SMALLINT CHECK (winning_number BETWEEN 1 AND 10),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT rounds_lock_after_open CHECK (locks_at > opens_at),
  CONSTRAINT rounds_result_when_resolved CHECK (
    phase IN ('OPEN', 'LOCKED') OR winning_number IS NOT NULL
  )
);
-- Exactly one unsettled (live) round at a time: the shared global round.
CREATE UNIQUE INDEX rounds_one_live_uq ON rounds ((true)) WHERE phase <> 'SETTLED';
CREATE INDEX rounds_opens_at_idx ON rounds (opens_at DESC);

CREATE TABLE bids (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  round_id        UUID NOT NULL REFERENCES rounds(id),
  player_id       UUID NOT NULL REFERENCES players(id),
  machine_id      UUID NOT NULL REFERENCES machines(id),
  session_id      UUID REFERENCES player_sessions(id),
  request_id      TEXT NOT NULL,
  number          SMALLINT NOT NULL CHECK (number BETWEEN 1 AND 10),
  points          BIGINT NOT NULL CHECK (points > 0),
  status          TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CANCELLED', 'WON', 'LOST')),
  winning_points  BIGINT CHECK (winning_points >= 0),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  cancelled_at    TIMESTAMPTZ,
  CONSTRAINT bids_request_uq UNIQUE (machine_id, request_id),
  CONSTRAINT bids_cancel_consistent CHECK ((status = 'CANCELLED') = (cancelled_at IS NOT NULL)),
  CONSTRAINT bids_win_consistent CHECK (status <> 'WON' OR winning_points > 0)
);
CREATE INDEX bids_round_idx ON bids (round_id);
CREATE INDEX bids_round_machine_idx ON bids (round_id, machine_id);
CREATE INDEX bids_player_idx ON bids (player_id, created_at DESC);

CREATE TABLE round_results (
  round_id         UUID PRIMARY KEY REFERENCES rounds(id),
  winning_number   SMALLINT NOT NULL CHECK (winning_number BETWEEN 1 AND 10),
  seed             TEXT NOT NULL,
  per_number_bets  JSONB NOT NULL,   -- {"1": points, ..., "10": points}
  candidate_costs  JSONB NOT NULL,   -- engine cost per candidate number
  inputs           JSONB NOT NULL,   -- per-machine ratios used by the engine
  config_version   INTEGER NOT NULL REFERENCES payout_config(version),
  rule_version     INTEGER NOT NULL REFERENCES result_rules(version),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------- Wallet transactions (player wallet ledger) ----------
CREATE TABLE wallet_transactions (
  id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  player_id        UUID NOT NULL REFERENCES wallet_accounts(player_id),
  type             TEXT NOT NULL CHECK (type IN ('GRANT', 'BET_DEBIT', 'WIN_CREDIT', 'ADJUST', 'REVERSAL')),
  amount           BIGINT NOT NULL,
  balance_after    BIGINT NOT NULL CHECK (balance_after >= 0),
  round_id         UUID REFERENCES rounds(id),
  bid_id           UUID REFERENCES bids(id),
  actor_user_id    UUID REFERENCES dashboard_users(id),
  idempotency_key  TEXT UNIQUE,
  note             TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT wallet_tx_sign CHECK (
    (type = 'BET_DEBIT' AND amount < 0) OR
    (type IN ('GRANT', 'WIN_CREDIT', 'REVERSAL') AND amount > 0) OR
    (type = 'ADJUST' AND amount <> 0)
  ),
  CONSTRAINT wallet_tx_bid_link CHECK (type NOT IN ('BET_DEBIT', 'WIN_CREDIT', 'REVERSAL') OR bid_id IS NOT NULL)
);
CREATE INDEX wallet_tx_player_idx ON wallet_transactions (player_id, id DESC);
-- One debit, one credit, one reversal per bid at most.
CREATE UNIQUE INDEX wallet_tx_bid_type_uq ON wallet_transactions (bid_id, type) WHERE bid_id IS NOT NULL;
CREATE TRIGGER wallet_transactions_append_only BEFORE UPDATE OR DELETE ON wallet_transactions
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- ---------- Client request idempotency (bet:place / cancel / clear, bet:status) ----------
CREATE TABLE client_requests (
  machine_id  UUID NOT NULL REFERENCES machines(id),
  request_id  TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('BET_PLACE', 'BET_CANCEL', 'BET_CLEAR')),
  round_id    UUID REFERENCES rounds(id),
  status      TEXT NOT NULL CHECK (status IN ('CONFIRMED', 'REJECTED')),
  error_code  TEXT,
  response    JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (machine_id, request_id),
  CONSTRAINT client_requests_error CHECK ((status = 'REJECTED') = (error_code IS NOT NULL))
);
CREATE INDEX client_requests_created_idx ON client_requests (created_at);

-- ---------- Machine accounting (machine-keyed; never player-keyed) ----------
-- Cumulative totals per machine; never reset (carry-forward across days/months).
CREATE TABLE machine_accounts (
  machine_id           UUID PRIMARY KEY REFERENCES machines(id),
  cum_bet              BIGINT NOT NULL DEFAULT 0 CHECK (cum_bet >= 0),
  cum_won              BIGINT NOT NULL DEFAULT 0 CHECK (cum_won >= 0),
  rounds_with_bets     INTEGER NOT NULL DEFAULT 0 CHECK (rounds_with_bets >= 0),
  warmup_completed_at  TIMESTAMPTZ,
  last_round_id        UUID REFERENCES rounds(id),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One row per machine per round with bets. Append-only.
CREATE TABLE machine_ledger (
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  machine_id     UUID NOT NULL REFERENCES machines(id),
  round_id       UUID NOT NULL REFERENCES rounds(id),
  account_day    DATE NOT NULL,
  bet            BIGINT NOT NULL CHECK (bet >= 0),
  won            BIGINT NOT NULL CHECK (won >= 0),
  net            BIGINT GENERATED ALWAYS AS (bet - won) STORED,
  cum_bet_after  BIGINT NOT NULL CHECK (cum_bet_after >= 0),
  cum_won_after  BIGINT NOT NULL CHECK (cum_won_after >= 0),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT machine_ledger_round_uq UNIQUE (machine_id, round_id)
);
CREATE INDEX machine_ledger_day_idx ON machine_ledger (machine_id, account_day);
CREATE TRIGGER machine_ledger_append_only BEFORE UPDATE OR DELETE ON machine_ledger
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- Daily snapshot with carry-forward: opening = previous closing.
CREATE TABLE machine_daily_totals (
  machine_id        UUID NOT NULL REFERENCES machines(id),
  account_day       DATE NOT NULL,
  opening_cum_bet   BIGINT NOT NULL CHECK (opening_cum_bet >= 0),
  opening_cum_won   BIGINT NOT NULL CHECK (opening_cum_won >= 0),
  day_bet           BIGINT NOT NULL DEFAULT 0 CHECK (day_bet >= 0),
  day_won           BIGINT NOT NULL DEFAULT 0 CHECK (day_won >= 0),
  rounds_with_bets  INTEGER NOT NULL DEFAULT 0 CHECK (rounds_with_bets >= 0),
  closing_cum_bet   BIGINT NOT NULL,
  closing_cum_won   BIGINT NOT NULL,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (machine_id, account_day),
  CONSTRAINT daily_closing_bet CHECK (closing_cum_bet = opening_cum_bet + day_bet),
  CONSTRAINT daily_closing_won CHECK (closing_cum_won = opening_cum_won + day_won)
);
CREATE INDEX machine_daily_totals_day_idx ON machine_daily_totals (account_day);

-- Weekly / monthly views built from daily rows (opening of first day, closing of last day).
CREATE VIEW machine_weekly_totals AS
SELECT machine_id,
       date_trunc('week', account_day)::date AS period_start,
       (array_agg(opening_cum_bet ORDER BY account_day))[1] AS opening_cum_bet,
       (array_agg(opening_cum_won ORDER BY account_day))[1] AS opening_cum_won,
       sum(day_bet)::bigint AS period_bet,
       sum(day_won)::bigint AS period_won,
       sum(rounds_with_bets)::int AS rounds_with_bets,
       (array_agg(closing_cum_bet ORDER BY account_day DESC))[1] AS closing_cum_bet,
       (array_agg(closing_cum_won ORDER BY account_day DESC))[1] AS closing_cum_won
FROM machine_daily_totals
GROUP BY machine_id, date_trunc('week', account_day);

CREATE VIEW machine_monthly_totals AS
SELECT machine_id,
       date_trunc('month', account_day)::date AS period_start,
       (array_agg(opening_cum_bet ORDER BY account_day))[1] AS opening_cum_bet,
       (array_agg(opening_cum_won ORDER BY account_day))[1] AS opening_cum_won,
       sum(day_bet)::bigint AS period_bet,
       sum(day_won)::bigint AS period_won,
       sum(rounds_with_bets)::int AS rounds_with_bets,
       (array_agg(closing_cum_bet ORDER BY account_day DESC))[1] AS closing_cum_bet,
       (array_agg(closing_cum_won ORDER BY account_day DESC))[1] AS closing_cum_won
FROM machine_daily_totals
GROUP BY machine_id, date_trunc('month', account_day);

-- ---------- Audit ----------
CREATE TABLE audit_log (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_type   TEXT NOT NULL CHECK (actor_type IN ('ADMIN', 'OPERATOR', 'SYSTEM', 'TERMINAL')),
  actor_id     UUID,
  action       TEXT NOT NULL,
  entity_type  TEXT NOT NULL,
  entity_id    TEXT,
  before       JSONB,
  after        JSONB,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_entity_idx ON audit_log (entity_type, entity_id);
CREATE INDEX audit_log_created_idx ON audit_log (created_at DESC);
CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
