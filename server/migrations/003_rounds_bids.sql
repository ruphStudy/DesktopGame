-- 003_rounds_bids: scheduler timeline, per-machine per-number bid totals.

-- Lock-phase end (LOCKED → RESOLVING) is stored so restarts keep the same timeline.
ALTER TABLE rounds ADD COLUMN resolves_at TIMESTAMPTZ;
UPDATE rounds SET resolves_at = locks_at WHERE resolves_at IS NULL;
ALTER TABLE rounds ALTER COLUMN resolves_at SET NOT NULL;
ALTER TABLE rounds ADD CONSTRAINT rounds_resolve_after_lock CHECK (resolves_at >= locks_at);

-- RESOLVING may exist without a number (result selection runs inside RESOLVING).
ALTER TABLE rounds DROP CONSTRAINT rounds_result_when_resolved;
ALTER TABLE rounds ADD CONSTRAINT rounds_result_when_resolved CHECK (
  phase IN ('OPEN', 'LOCKED', 'RESOLVING') OR winning_number IS NOT NULL
);
ALTER TABLE rounds ADD CONSTRAINT rounds_spin_timeline CHECK (
  phase NOT IN ('SPINNING', 'SETTLED') OR (spin_start_at IS NOT NULL AND spin_ends_at > spin_start_at)
);
ALTER TABLE rounds ADD CONSTRAINT rounds_settled_at CHECK ((phase = 'SETTLED') = (settled_at IS NOT NULL));

-- Running totals of ACTIVE bid points per round, machine and number (engine input in Sprint 6).
CREATE TABLE round_bid_totals (
  round_id      UUID NOT NULL REFERENCES rounds(id),
  machine_id    UUID NOT NULL REFERENCES machines(id),
  number        SMALLINT NOT NULL CHECK (number BETWEEN 1 AND 10),
  total_points  BIGINT NOT NULL DEFAULT 0 CHECK (total_points >= 0),
  bid_count     INTEGER NOT NULL DEFAULT 0 CHECK (bid_count >= 0),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (round_id, machine_id, number)
);

CREATE INDEX bids_round_player_idx ON bids (round_id, player_id) WHERE status = 'ACTIVE';
CREATE INDEX rounds_settled_idx ON rounds (settled_at DESC) WHERE phase = 'SETTLED';
