import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import type { FastifyInstance } from "fastify";

// Serves the operator/admin web dashboard (server/dashboard/dist) at /dashboard/.
// The dashboard is a separate web app; the game itself remains the Electron desktop app.
function findDashboardDist(): string | null {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    const candidate = path.join(dir, "dashboard", "dist");
    if (existsSync(path.join(candidate, "index.html"))) return candidate;
    dir = path.dirname(dir);
  }
  return null;
}

export async function registerDashboardStatic(app: FastifyInstance): Promise<void> {
  const root = findDashboardDist();
  app.get("/dashboard", async (_req, reply) => reply.redirect("/dashboard/"));
  if (!root) {
    app.get("/dashboard/", async (_req, reply) =>
      reply.type("text/plain").send("Dashboard not built. Run: npm run dashboard:build"),
    );
    return;
  }
  await app.register(fastifyStatic, {
    root,
    prefix: "/dashboard/",
    index: ["index.html"],
    // Hashed assets are immutable; index.html is always revalidated.
    setHeaders: (res, file) => {
      res.setHeader("Cache-Control", file.endsWith("index.html") ? "no-cache" : "public, max-age=31536000, immutable");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("X-Frame-Options", "DENY");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
      );
    },
  });
}
