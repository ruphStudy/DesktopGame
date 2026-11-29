-- 006_license_lifecycle: stable machine identity (v2), admin rebind, signed validFrom/grace.
-- Additive only: existing machines, licenses, wallets, operators and history are untouched.

-- ---------- Licenses: signed format v2 (validFrom + graceDays signed) ----------
ALTER TABLE licenses ADD COLUMN format_version SMALLINT NOT NULL DEFAULT 1 CHECK (format_version IN (1, 2));
ALTER TABLE licenses ADD COLUMN grace_days SMALLINT NOT NULL DEFAULT 0 CHECK (grace_days BETWEEN 0 AND 30);
ALTER TABLE licenses DROP CONSTRAINT licenses_source_check;
ALTER TABLE licenses ADD CONSTRAINT licenses_source_check
  CHECK (source IN ('ISSUED', 'RENEWAL', 'LEGACY_ORDER', 'LEGACY_FILE', 'MIGRATION', 'REBIND'));
ALTER TABLE licenses ADD CONSTRAINT licenses_grace_v2_only CHECK (format_version = 2 OR grace_days = 0);

CREATE OR REPLACE FUNCTION licenses_guard_signed() RETURNS trigger AS $$
BEGIN
  IF NEW.id <> OLD.id OR NEW.machine_code <> OLD.machine_code OR NEW.customer_id <> OLD.customer_id
     OR NEW.plan <> OLD.plan OR NEW.games <> OLD.games OR NEW.issued_at <> OLD.issued_at
     OR NEW.expires_at_text <> OLD.expires_at_text OR NEW.signature <> OLD.signature
     OR NEW.license_file <> OLD.license_file OR NEW.source <> OLD.source
     OR NEW.format_version <> OLD.format_version OR NEW.grace_days <> OLD.grace_days
     OR (OLD.format_version = 2 AND NEW.valid_from <> OLD.valid_from) THEN
    RAISE EXCEPTION 'signed license fields are immutable';
  END IF;
  IF OLD.revoked_at IS NOT NULL AND (NEW.revoked_at IS NULL OR NEW.revoked_at <> OLD.revoked_at) THEN
    RAISE EXCEPTION 'license revocation is permanent';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ---------- Machines: identity version ----------
-- identity_version 1 = machine_code is the legacy hardware fingerprint; 2 = stable OS identifier.
-- legacy_machine_code keeps the pre-migration code (history / lookups); never used to authenticate.
ALTER TABLE machines ADD COLUMN identity_version SMALLINT NOT NULL DEFAULT 1 CHECK (identity_version IN (1, 2));
ALTER TABLE machines ADD COLUMN legacy_machine_code TEXT;
ALTER TABLE machines ADD COLUMN identity_migrated_at TIMESTAMPTZ;
CREATE UNIQUE INDEX machines_legacy_code_uq ON machines (legacy_machine_code) WHERE legacy_machine_code IS NOT NULL;

-- ---------- Identity change history (append-only) ----------
CREATE TABLE machine_identity_changes (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  machine_id            UUID NOT NULL REFERENCES machines(id),
  kind                  TEXT NOT NULL CHECK (kind IN ('MIGRATION', 'REBIND')),
  old_machine_code      TEXT NOT NULL,
  new_machine_code      TEXT NOT NULL,
  reason                TEXT NOT NULL,
  revoked_license_ids   UUID[] NOT NULL DEFAULT '{}',
  replacement_license_ids UUID[] NOT NULL DEFAULT '{}',
  actor_type            TEXT NOT NULL,
  actor_id              UUID,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX machine_identity_changes_machine_idx ON machine_identity_changes (machine_id, created_at DESC);
CREATE TRIGGER machine_identity_changes_append_only BEFORE UPDATE OR DELETE ON machine_identity_changes
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
