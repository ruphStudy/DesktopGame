import type { Pool, PoolClient } from "./db/pool.js";

export type ActorType = "ADMIN" | "OPERATOR" | "SYSTEM" | "TERMINAL";

export interface Actor {
  type: ActorType;
  id: string | null;
}

export const SYSTEM_ACTOR: Actor = { type: "SYSTEM", id: null };

export async function writeAudit(
  db: Pool | PoolClient,
  actor: Actor,
  action: string,
  entityType: string,
  entityId: string | null,
  before: unknown = null,
  after: unknown = null,
): Promise<void> {
  await db.query(
    `INSERT INTO audit_log (actor_type, actor_id, action, entity_type, entity_id, before, after)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [actor.type, actor.id, action, entityType, entityId, JSON.stringify(before), JSON.stringify(after)],
  );
}
