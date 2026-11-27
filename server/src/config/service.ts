import type { Pool, PoolClient } from "../db/pool.js";
import { withTransaction } from "../db/tx.js";
import { DEFAULT_PAYOUT_CONFIG, type PayoutConfig } from "./defaults.js";
import { defaultRulesText } from "./rules.js";
import { parsePayoutConfig } from "./schema.js";

export interface ActiveConfig {
  version: number;
  config: PayoutConfig;
  ruleVersion: number;
}

/** Seeds config v1 and rules v1 from approved defaults if the database has none. Idempotent. */
export async function ensureDefaultConfig(pool: Pool): Promise<void> {
  await withTransaction(pool, async (tx) => {
    await tx.query("LOCK TABLE payout_config IN EXCLUSIVE MODE");
    const { rowCount } = await tx.query("SELECT 1 FROM payout_config LIMIT 1");
    if (rowCount) return;
    const config = parsePayoutConfig(DEFAULT_PAYOUT_CONFIG);
    await tx.query(
      "INSERT INTO payout_config (version, config, is_active, note) VALUES (1, $1, true, 'Approved defaults')",
      [JSON.stringify(config)],
    );
    const rules = defaultRulesText(config);
    await tx.query(
      "INSERT INTO result_rules (version, config_version, title, body, is_active) VALUES (1, 1, $1, $2, true)",
      [rules.title, rules.body],
    );
    await audit(tx, "config.seed", "payout_config", "1", null, config);
  });
  await upgradeActiveConfig(pool);
}

/**
 * If the active version predates current config keys (warm-up `minBetVolume`, `resultEngine`),
 * publishes a NEW version with those keys filled from approved defaults (history is kept;
 * rules text is regenerated to match). Idempotent. Returns the new version, or null.
 */
export async function upgradeActiveConfig(pool: Pool): Promise<number | null> {
  const { rows } = await pool.query("SELECT version, config FROM payout_config WHERE is_active");
  if (!rows[0]) return null;
  const raw = rows[0].config as Record<string, any>;
  const missingVolume = raw.warmup?.minBetVolume === undefined;
  const missingEngine = raw.resultEngine === undefined;
  if (!missingVolume && !missingEngine) return null;
  const merged = parsePayoutConfig({
    ...raw,
    resultEngine: raw.resultEngine ?? DEFAULT_PAYOUT_CONFIG.resultEngine,
    warmup: { ...raw.warmup, minBetVolume: raw.warmup?.minBetVolume ?? DEFAULT_PAYOUT_CONFIG.warmup.minBetVolume },
  });
  const v = await publishConfigVersion(pool, {
    config: merged,
    actorUserId: null,
    note: `Upgrade of v${rows[0].version}: warm-up volume threshold and result engine`,
  });
  return v.version;
}

export async function getActiveConfig(db: Pool | PoolClient): Promise<ActiveConfig | null> {
  const { rows } = await db.query<{ version: number; config: unknown; rule_version: number | null }>(
    `SELECT c.version, c.config, r.version AS rule_version
       FROM payout_config c
       LEFT JOIN result_rules r ON r.is_active
      WHERE c.is_active`,
  );
  const row = rows[0];
  if (!row || row.rule_version === null) return null;
  return { version: row.version, config: parsePayoutConfig(row.config), ruleVersion: row.rule_version };
}

/**
 * Publishes a new config version (applies from the next round, §7.8) with its rules text.
 * Validation enforces the fixed game rules (1–10, 9×).
 */
export async function publishConfigVersion(
  pool: Pool,
  input: { config: PayoutConfig; actorUserId: string | null; note?: string },
): Promise<ActiveConfig> {
  const config = parsePayoutConfig(input.config);
  return withTransaction(pool, async (tx) => {
    await tx.query("LOCK TABLE payout_config IN EXCLUSIVE MODE");
    const prev = await getActiveConfig(tx);
    const { rows } = await tx.query<{ next: number }>("SELECT COALESCE(MAX(version), 0) + 1 AS next FROM payout_config");
    const version = rows[0].next;
    const { rows: rr } = await tx.query<{ next: number }>("SELECT COALESCE(MAX(version), 0) + 1 AS next FROM result_rules");
    const ruleVersion = rr[0].next;

    await tx.query("UPDATE payout_config SET is_active = false WHERE is_active");
    await tx.query(
      "INSERT INTO payout_config (version, config, is_active, note, created_by) VALUES ($1, $2, true, $3, $4)",
      [version, JSON.stringify(config), input.note ?? null, input.actorUserId],
    );
    const rules = defaultRulesText(config);
    await tx.query("UPDATE result_rules SET is_active = false WHERE is_active");
    await tx.query(
      "INSERT INTO result_rules (version, config_version, title, body, is_active, published_by) VALUES ($1, $2, $3, $4, true, $5)",
      [ruleVersion, version, rules.title, rules.body, input.actorUserId],
    );
    await audit(tx, "config.publish", "payout_config", String(version), prev?.config ?? null, config, input.actorUserId);
    return { version, config, ruleVersion };
  });
}

async function audit(
  tx: PoolClient,
  action: string,
  entityType: string,
  entityId: string,
  before: unknown,
  after: unknown,
  actorId: string | null = null,
): Promise<void> {
  await tx.query(
    `INSERT INTO audit_log (actor_type, actor_id, action, entity_type, entity_id, before, after)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [actorId ? "ADMIN" : "SYSTEM", actorId, action, entityType, entityId, JSON.stringify(before), JSON.stringify(after)],
  );
}
