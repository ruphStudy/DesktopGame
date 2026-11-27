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
  })
  .superRefine((env, ctx) => {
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

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid environment configuration:\n${details}`);
  }
  return parsed.data;
}
