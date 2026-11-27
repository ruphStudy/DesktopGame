// Publishes a new config version from the active one with a chosen result engine
// (history is kept; rules text is regenerated; applies from the next round).
// Usage: npm run config:engine -- TARGET_BALANCED_V1 [--sim]
import { getActiveConfig, publishConfigVersion } from "../config/service.js";
import { createPool } from "../db/pool.js";
import { resolveDatabaseUrl } from "../db/safety.js";
import { loadEnv } from "../env.js";

const engine = process.argv[2];
if (engine !== "TARGET_BALANCED_V1" && engine !== "UNIFORM_RANDOM_V1") {
  console.error("Usage: npm run config:engine -- <TARGET_BALANCED_V1|UNIFORM_RANDOM_V1> [--sim]");
  process.exit(1);
}
const pool = createPool(resolveDatabaseUrl(loadEnv(), { simulation: process.argv.includes("--sim") }), 2);
try {
  const active = await getActiveConfig(pool);
  if (!active) throw new Error("no active config; run migrate first");
  if (active.config.resultEngine === engine) {
    console.log(`v${active.version} already uses ${engine}; nothing published`);
  } else {
    const v = await publishConfigVersion(pool, {
      config: { ...active.config, resultEngine: engine },
      actorUserId: null,
      note: `Result engine ${active.config.resultEngine} → ${engine}`,
    });
    console.log(`published config v${v.version} (rules v${v.ruleVersion}) with ${engine}; applies from the next round`);
  }
} finally {
  await pool.end();
}
