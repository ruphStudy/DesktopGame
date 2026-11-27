-- 004_results_settlement: commit-reveal seeds, result audit fields, immutable results.

-- Public commitment = SHA-256(server_seed), stored on the round when it opens.
ALTER TABLE rounds ADD COLUMN seed_commitment TEXT;

-- Secret seed kept apart from round rows; revealed (via round_results / verification API) after settlement.
CREATE TABLE round_seeds (
  round_id     UUID PRIMARY KEY REFERENCES rounds(id),
  server_seed  TEXT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE round_results
  ADD COLUMN engine_id         TEXT,
  ADD COLUMN engine_version    INTEGER,
  ADD COLUMN seed_commitment   TEXT,
  ADD COLUMN spin_duration_ms  INTEGER,
  ADD COLUMN input_hash        TEXT,
  ADD COLUMN total_bet         BIGINT,
  ADD COLUMN total_payout      BIGINT,
  ADD COLUMN winning_bids      INTEGER,
  ADD COLUMN analysis          JSONB;

-- A finalized result can never be changed or removed.
CREATE TRIGGER round_results_append_only BEFORE UPDATE OR DELETE ON round_results
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE OR REPLACE FUNCTION forbid_result_change() RETURNS trigger AS $$
BEGIN
  IF OLD.winning_number IS NOT NULL AND NEW.winning_number IS DISTINCT FROM OLD.winning_number THEN
    RAISE EXCEPTION 'winning_number of round % is final', OLD.id;
  END IF;
  IF OLD.seed_commitment IS NOT NULL AND NEW.seed_commitment IS DISTINCT FROM OLD.seed_commitment THEN
    RAISE EXCEPTION 'seed_commitment of round % is final', OLD.id;
  END IF;
  IF OLD.phase = 'SETTLED' AND NEW.phase <> 'SETTLED' THEN
    RAISE EXCEPTION 'round % is settled', OLD.id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER rounds_result_final BEFORE UPDATE ON rounds FOR EACH ROW EXECUTE FUNCTION forbid_result_change();

-- Settled bids are final.
CREATE OR REPLACE FUNCTION forbid_settled_bid_change() RETURNS trigger AS $$
BEGIN
  IF OLD.status IN ('WON', 'LOST', 'CANCELLED') AND (NEW.status <> OLD.status OR NEW.winning_points IS DISTINCT FROM OLD.winning_points) THEN
    RAISE EXCEPTION 'bid % is final', OLD.id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER bids_final BEFORE UPDATE ON bids FOR EACH ROW EXECUTE FUNCTION forbid_settled_bid_change();
