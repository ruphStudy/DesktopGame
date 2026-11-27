// Initial administrator setup (no hardcoded credentials).
// Usage:  npm run admin:create -- --email admin@example.com
// The password is read from stdin (prompted when interactive, or piped), never from argv.
import { createInterface } from "node:readline";
import { createDashboardUser } from "../auth/dashboardAuth.js";
import { createPool } from "../db/pool.js";
import { resolveDatabaseUrl } from "../db/safety.js";
import { loadEnv } from "../env.js";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function readPassword(): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
  if (process.stdin.isTTY) {
    // Mask typed characters.
    const out = rl as unknown as { _writeToOutput: (s: string) => void; output: NodeJS.WriteStream };
    process.stdout.write("Password (min 12 chars): ");
    out._writeToOutput = (s: string) => {
      if (s.includes("\n") || s.includes("\r")) process.stdout.write("\n");
    };
  }
  return new Promise((resolve) => rl.once("line", (line) => { rl.close(); resolve(line); }));
}

async function main(): Promise<void> {
  const email = arg("email");
  if (!email || !email.includes("@")) throw new Error("Usage: npm run admin:create -- --email <email>  (password via stdin)");
  const env = loadEnv();
  const pool = createPool(resolveDatabaseUrl(env), 2);
  try {
    const password = (await readPassword()).trim();
    const user = await createDashboardUser(pool, { email, password, role: "ADMIN", operatorId: null }, { type: "SYSTEM", id: null });
    console.log(`Administrator created: ${user.email} (${user.id})`);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  const msg = (err as { code?: string }).code === "23505" ? "A user with this email already exists." : (err as Error).message;
  console.error(msg);
  process.exit(1);
});
