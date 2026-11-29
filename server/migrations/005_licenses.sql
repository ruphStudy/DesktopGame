-- 005_licenses: unified licensing (Sprint 9B). Replaces the separate GameLicence
-- Express/MongoDB service. Spec: docs/sprint-09b-license-integration.md.
-- Signed license fields are immutable; only linkage and revocation may change.

-- Operator ↔ signed customerId. New licenses sign customerId = 'OP-' || operator id.
ALTER TABLE operators ADD COLUMN license_customer_id TEXT;
UPDATE operators SET license_customer_id = 'OP-' || id::text WHERE license_customer_id IS NULL;
ALTER TABLE operators ALTER COLUMN license_customer_id SET NOT NULL;
CREATE UNIQUE INDEX operators_license_customer_uq ON operators (license_customer_id);
CREATE OR REPLACE FUNCTION operators_default_customer_id() RETURNS trigger AS $$
BEGIN
  IF NEW.license_customer_id IS NULL THEN NEW.license_customer_id := 'OP-' || NEW.id::text; END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER operators_customer_id BEFORE INSERT ON operators FOR EACH ROW EXECUTE FUNCTION operators_default_customer_id();

CREATE TABLE licenses (
  id               UUID PRIMARY KEY,                      -- signed licenseId
  machine_code     TEXT NOT NULL CHECK (machine_code ~ '^[A-F0-9]{12}$'),  -- signed machineId (normalized)
  machine_id       UUID REFERENCES machines(id),          -- NULL until the machine is registered
  operator_id      UUID REFERENCES operators(id),         -- NULL for unlinked legacy licenses
  customer_id      TEXT NOT NULL,                         -- signed
  customer_name    TEXT NOT NULL DEFAULT '',
  plan             TEXT NOT NULL,                         -- signed
  games            TEXT[] NOT NULL,                       -- signed
  issued_at        TEXT NOT NULL,                         -- signed ISO string, byte-exact
  valid_from       TIMESTAMPTZ NOT NULL,
  expires_at_text  TEXT NOT NULL,                         -- signed ISO string, byte-exact
  expires_at       TIMESTAMPTZ NOT NULL,
  signature        TEXT NOT NULL,
  license_file     TEXT NOT NULL,                         -- exact .license file content served on download
  source           TEXT NOT NULL CHECK (source IN ('ISSUED', 'RENEWAL', 'LEGACY_ORDER', 'LEGACY_FILE')),
  renewed_from     UUID REFERENCES licenses(id),
  legacy_order_id  TEXT UNIQUE,
  revoked_at       TIMESTAMPTZ,
  revoked_reason   TEXT,
  activated_at     TIMESTAMPTZ,                           -- set once, when used for terminal activation
  created_by       UUID REFERENCES dashboard_users(id),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (revoked_at IS NULL OR revoked_reason IS NOT NULL)
);
CREATE INDEX licenses_machine_idx ON licenses (machine_id, expires_at DESC);
CREATE INDEX licenses_machine_code_idx ON licenses (machine_code);
CREATE INDEX licenses_operator_idx ON licenses (operator_id);

CREATE OR REPLACE FUNCTION licenses_guard_signed() RETURNS trigger AS $$
BEGIN
  IF NEW.id <> OLD.id OR NEW.machine_code <> OLD.machine_code OR NEW.customer_id <> OLD.customer_id
     OR NEW.plan <> OLD.plan OR NEW.games <> OLD.games OR NEW.issued_at <> OLD.issued_at
     OR NEW.expires_at_text <> OLD.expires_at_text OR NEW.signature <> OLD.signature
     OR NEW.license_file <> OLD.license_file OR NEW.source <> OLD.source THEN
    RAISE EXCEPTION 'signed license fields are immutable';
  END IF;
  IF OLD.revoked_at IS NOT NULL AND (NEW.revoked_at IS NULL OR NEW.revoked_at <> OLD.revoked_at) THEN
    RAISE EXCEPTION 'license revocation is permanent';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER licenses_signed_immutable BEFORE UPDATE ON licenses FOR EACH ROW EXECUTE FUNCTION licenses_guard_signed();
CREATE TRIGGER licenses_no_delete BEFORE DELETE ON licenses FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- Legacy GameLicence `orders` collection, preserved verbatim for history (read-only).
-- No payment processing runs in this backend.
CREATE TABLE legacy_license_orders (
  legacy_id          TEXT PRIMARY KEY,                   -- Mongo ObjectId hex
  machine_code       TEXT NOT NULL,
  plan               TEXT NOT NULL,
  amount             NUMERIC,
  currency           TEXT,
  status             TEXT NOT NULL,
  razorpay_order_id  TEXT,
  payment_id         TEXT,
  verified_at        TIMESTAMPTZ,
  license_id         UUID,
  issued_at          TIMESTAMPTZ,
  expires_at         TIMESTAMPTZ,
  created_at         TIMESTAMPTZ,
  updated_at         TIMESTAMPTZ,
  raw                JSONB NOT NULL,
  imported_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TRIGGER legacy_license_orders_append_only BEFORE UPDATE OR DELETE ON legacy_license_orders
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
