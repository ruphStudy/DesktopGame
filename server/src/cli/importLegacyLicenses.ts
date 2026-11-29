// Legacy GameLicence → PostgreSQL migration (Sprint 9B). Safe and repeatable:
//  - reads files only (a `mongoexport` of the `orders` collection and/or .license files); no MongoDB driver/connection;
//  - DRY RUN by default (everything runs in one transaction that is rolled back); --apply commits;
//  - idempotent: orders keyed by Mongo _id, licenses by licenseId (+ signature check); re-runs report ALREADY_PRESENT;
//  - every license signature is verified with the desktop public key; invalid ones are reported, never stored.
// Usage:
//   mongoexport --uri "$MONGODB_URI" --collection orders --jsonArray --out orders.json   (run against the legacy DB)
//   npm run licenses:import-legacy -- --orders orders.json [--files ./licenses-dir] [--apply] [--sim]
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { SYSTEM_ACTOR } from "../audit.js";
import { createPool } from "../db/pool.js";
import { resolveDatabaseUrl } from "../db/safety.js";
import { loadEnv } from "../env.js";
import { importLicense, type ImportOutcome } from "../licensing/service.js";
import { LicenseSigner } from "../licensing/signing.js";

const argv = process.argv.slice(2);
const arg = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const apply = argv.includes("--apply");
const ordersPath = arg("--orders");
const filesDir = arg("--files");
if (!ordersPath && !filesDir) {
  console.error("Usage: npm run licenses:import-legacy -- [--orders orders.json] [--files dir] [--apply] [--sim]");
  process.exit(1);
}

/** Mongo Extended JSON (relaxed or canonical) → plain values. */
function ej(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(ej);
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    if ("$oid" in o) return String(o.$oid);
    if ("$date" in o) {
      const d = o.$date as unknown;
      return new Date(typeof d === "object" && d && "$numberLong" in d ? Number((d as Record<string, unknown>).$numberLong) : (d as string));
    }
    for (const k of ["$numberInt", "$numberLong", "$numberDouble", "$numberDecimal"]) if (k in o) return Number(o[k]);
    return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, ej(x)]));
  }
  return v;
}

function readOrders(p: string): Record<string, unknown>[] {
  const text = readFileSync(p, "utf8").trim();
  const raw = text.startsWith("[") ? JSON.parse(text) : text.split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
  return (raw as unknown[]).map((r) => ej(r) as Record<string, unknown>);
}

const env = loadEnv();
const signer = LicenseSigner.load({ publicKeyPath: env.LICENSE_PUBLIC_KEY_PATH }); // verification only
const pool = createPool(resolveDatabaseUrl(env, { simulation: argv.includes("--sim") }), 2);
const tally: Record<string, number> = {};
const bump = (k: string) => (tally[k] = (tally[k] ?? 0) + 1);
const client = await pool.connect();
try {
  await client.query("BEGIN");
  if (ordersPath) {
    for (const o of readOrders(ordersPath)) {
      const id = String(o._id ?? "");
      if (!/^[0-9a-f]{24}$/i.test(id) || typeof o.machineId !== "string" || typeof o.plan !== "string") {
        bump("order.skipped_malformed");
        continue;
      }
      const date = (v: unknown) => (v instanceof Date && !Number.isNaN(v.getTime()) ? v : null);
      const { rowCount } = await client.query(
        `INSERT INTO legacy_license_orders (legacy_id, machine_code, plan, amount, currency, status, razorpay_order_id, payment_id,
                                            verified_at, license_id, issued_at, expires_at, created_at, updated_at, raw)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) ON CONFLICT (legacy_id) DO NOTHING`,
        [
          id, o.machineId, o.plan, typeof o.amount === "number" ? o.amount : null, (o.currency as string) ?? null, String(o.status ?? "UNKNOWN"),
          (o.razorpayOrderId as string) ?? null, (o.paymentId as string) ?? null, date(o.verifiedAt),
          /^[0-9a-f-]{36}$/i.test(String(o.licenseId ?? "")) ? o.licenseId : null, date(o.issuedAt), date(o.expiresAt),
          date(o.createdAt), date(o.updatedAt), JSON.stringify({ ...o, licenseFile: o.licenseFile ? "[stored in licenses]" : undefined }),
        ],
      );
      bump(rowCount ? "order.imported" : "order.already_present");
      if (o.status === "LICENSE_ISSUED" && typeof o.licenseFile === "string") {
        await client.query("SAVEPOINT lic");
        const r: ImportOutcome = await importLicense(client, signer, SYSTEM_ACTOR, o.licenseFile, { source: "LEGACY_ORDER", legacyOrderId: id });
        await client.query("RELEASE SAVEPOINT lic");
        bump(`license.${r.result.toLowerCase()}${r.error ? "." + r.error : ""}`);
      }
    }
  }
  if (filesDir) {
    for (const f of readdirSync(filesDir).filter((n) => n.endsWith(".license"))) {
      const p = path.join(filesDir, f);
      if (!statSync(p).isFile()) continue;
      const r = await importLicense(client, signer, SYSTEM_ACTOR, readFileSync(p, "utf8"), { source: "LEGACY_FILE" });
      bump(`license.${r.result.toLowerCase()}${r.error ? "." + r.error : ""}`);
      if (r.result === "INVALID") console.warn(`  ${f}: ${r.error}`);
    }
  }
  await client.query(apply ? "COMMIT" : "ROLLBACK");
  console.log(`${apply ? "APPLIED" : "DRY RUN (nothing written; add --apply)"}:`, tally);
} catch (err) {
  await client.query("ROLLBACK").catch(() => undefined);
  console.error("Import failed, nothing written:", (err as Error).message);
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}
