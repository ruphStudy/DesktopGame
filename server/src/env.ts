import "dotenv/config";
import { z } from "zod";

function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const EnvSchema = z
  .object({
    APP_ENV: z.enum(["development", "simulation", "production"]).default("development"),
    HOST: z.string().min(1).default("127.0.0.1"),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
    DATABASE_URL: z.string().url().optional(),
    SIM_DATABASE_URL: z.string().url().optional(),
    DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
    ACCOUNTING_TZ: z.string().refine(isValidTimeZone, "Invalid IANA timezone").default("UTC"),
    TERMINAL_JWT_SECRET: z.string().min(32, "must be at least 32 characters").optional(),
    COOKIE_SECURE: z
      .enum(["true", "false"])
      .optional()
      .transform((v) => (v === undefined ? undefined : v === "true")),
    PLAYER_IDLE_MINUTES: z.coerce.number().int().min(1).max(24 * 60).default(30),
    // Unified licensing (Sprint 9B). Keys are file paths outside the repo; never commit them.
    LICENSE_PRIVATE_KEY_PATH: z.string().min(1).optional(),
    LICENSE_PUBLIC_KEY_PATH: z.string().min(1).optional(),
    LICENSE_ENFORCEMENT: z.enum(["required", "off"]).optional(),
    // License lifecycle: format 2 signs validFrom/graceDays (desktop builds with stable machine IDs);
    // 1 = legacy format for older desktop builds. Grace period after expiry is off (0) by default.
    LICENSE_FORMAT_VERSION: z.coerce.number().int().min(1).max(2).default(2),
    LICENSE_GRACE_DAYS: z.coerce.number().int().min(0).max(30).default(0),
    // Sprint 11: set when running behind a TLS reverse proxy ("true" or proxy addresses/CIDRs, e.g. 127.0.0.1).
    TRUST_PROXY: z.string().optional(),
    PUBLIC_URL: z.string().url().optional(), // external https:// origin (production)
  })
  .superRefine((env, ctx) => {
    const dbName = (u?: string) => {
      try {
        return u ? new URL(u).pathname.replace(/^\//, "").toLowerCase() : "";
      } catch {
        return "";
      }
    };
    // Strict environment separation (Sprint 11).
    if (env.APP_ENV === "production") {
      const issue = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
      if (env.SIM_DATABASE_URL) issue("SIM_DATABASE_URL", "must not be set in production");
      if (/sim|test|verify|dev/.test(dbName(env.DATABASE_URL))) issue("DATABASE_URL", "production database name must not look like a dev/test/sim database");
      if (env.TERMINAL_JWT_SECRET && (env.TERMINAL_JWT_SECRET.length < 64 || /^(.)\1+$/.test(env.TERMINAL_JWT_SECRET) || /change|example|secret/i.test(env.TERMINAL_JWT_SECRET))) {
        issue("TERMINAL_JWT_SECRET", "use a random value of at least 64 hex characters (openssl rand -hex 32)");
      }
      if (env.COOKIE_SECURE === false) issue("COOKIE_SECURE", "must be true in production (HTTPS only)");
      if (env.LICENSE_ENFORCEMENT === "off") issue("LICENSE_ENFORCEMENT", "cannot be off in production");
      if (!env.LICENSE_PRIVATE_KEY_PATH) issue("LICENSE_PRIVATE_KEY_PATH", "required in production (license issuance/renewal)");
      if (env.LICENSE_PUBLIC_KEY_PATH) issue("LICENSE_PUBLIC_KEY_PATH", "production uses the public key embedded in the desktop app");
      if (!env.PUBLIC_URL || !env.PUBLIC_URL.startsWith("https://")) issue("PUBLIC_URL", "required in production and must be https://");
      if (env.LOG_LEVEL === "debug" || env.LOG_LEVEL === "trace") issue("LOG_LEVEL", "debug/trace logging is not allowed in production");
    } else if (/prod/.test(dbName(env.DATABASE_URL))) {
      ctx.addIssue({ code: "custom", path: ["DATABASE_URL"], message: `${env.APP_ENV} must not point at a production-named database` });
    }
    if (env.APP_ENV !== "simulation" && !env.TERMINAL_JWT_SECRET) {
      ctx.addIssue({ code: "custom", path: ["TERMINAL_JWT_SECRET"], message: "Required (generate: openssl rand -hex 32)" });
    }
    if (env.APP_ENV === "simulation") {
      if (!env.SIM_DATABASE_URL) {
        ctx.addIssue({ code: "custom", path: ["SIM_DATABASE_URL"], message: "Required when APP_ENV=simulation" });
      }
    } else if (!env.DATABASE_URL) {
      ctx.addIssue({ code: "custom", path: ["DATABASE_URL"], message: "Required" });
    }
  });

export type Env = z.infer<typeof EnvSchema>;

/** Terminals need a valid machine license unless explicitly disabled (simulation defaults to off). */
export function licenseEnforced(env: Env): boolean {
  return (env.LICENSE_ENFORCEMENT ?? (env.APP_ENV === "simulation" ? "off" : "required")) === "required";
}

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid environment configuration:\n${details}`);
  }
  return parsed.data;
}
