import type { FastifyInstance, FastifyRequest } from "fastify";

// Sprint 11: security headers + in-process rate limiting (no extra dependencies).
// The limiter is per backend instance (in memory); the deployment runs one instance
// behind a TLS reverse proxy (docs/production-deployment.md). Set TRUST_PROXY so req.ip
// is the client address, not the proxy's.

interface Rule {
  name: string;
  match: (req: FastifyRequest) => boolean;
  limit: number;
  windowMs: number;
}

const path = (req: FastifyRequest) => req.url.split("?")[0];
const RULES: Rule[] = [
  // Brute-force sensitive endpoints (accounts/PINs also lock themselves after repeated failures).
  { name: "dashboard-login", match: (r) => r.method === "POST" && path(r) === "/api/v1/auth/login", limit: 10, windowMs: 60_000 },
  { name: "terminal-activation", match: (r) => r.method === "POST" && /^\/api\/v1\/terminals\/activate(-license)?$/.test(path(r)), limit: 10, windowMs: 60_000 },
  { name: "terminal-token", match: (r) => r.method === "POST" && path(r) === "/api/v1/terminals/token", limit: 30, windowMs: 60_000 },
  { name: "player-login", match: (r) => r.method === "POST" && path(r) === "/api/v1/players/login", limit: 30, windowMs: 60_000 },
  { name: "license-import", match: (r) => r.method === "POST" && path(r) === "/api/v1/licenses/import", limit: 30, windowMs: 60_000 },
  // Everything under /api (many terminals may share one venue NAT address).
  { name: "api", match: (r) => r.url.startsWith("/api/"), limit: 1200, windowMs: 60_000 },
];

export class RateLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();
  private readonly timer: NodeJS.Timeout;
  constructor() {
    this.timer = setInterval(() => {
      const now = Date.now();
      for (const [k, v] of this.hits) if (v.resetAt <= now) this.hits.delete(k);
    }, 60_000);
    this.timer.unref();
  }
  /** Returns seconds to wait when over the limit, else 0. */
  take(key: string, limit: number, windowMs: number): number {
    const now = Date.now();
    const e = this.hits.get(key);
    if (!e || e.resetAt <= now) {
      this.hits.set(key, { count: 1, resetAt: now + windowMs });
      return 0;
    }
    e.count++;
    return e.count > limit ? Math.ceil((e.resetAt - now) / 1000) : 0;
  }
  close(): void {
    clearInterval(this.timer);
  }
}

export function registerSecurity(app: FastifyInstance, opts: { production: boolean; hsts: boolean }): void {
  const limiter = new RateLimiter();
  app.addHook("onClose", async () => limiter.close());

  app.addHook("onRequest", async (req, reply) => {
    for (const rule of RULES) {
      if (!rule.match(req)) continue;
      const wait = limiter.take(`${rule.name}|${req.ip}`, rule.limit, rule.windowMs);
      if (wait > 0) {
        req.log.warn({ rule: rule.name, ip: req.ip }, "rate limit exceeded");
        return reply.code(429).header("retry-after", String(wait)).send({ ok: false, code: "RATE_LIMITED", retryAfterSeconds: wait });
      }
    }
  });

  app.addHook("onSend", async (req, reply, payload) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("x-frame-options", "DENY");
    reply.header("referrer-policy", "no-referrer");
    reply.header("cross-origin-opener-policy", "same-origin");
    reply.header("cross-origin-resource-policy", "same-origin");
    reply.header("permissions-policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()");
    if (opts.hsts) reply.header("strict-transport-security", "max-age=31536000; includeSubDomains");
    if (req.url.startsWith("/api/")) {
      reply.header("cache-control", "no-store");
      reply.header("content-security-policy", "default-src 'none'; frame-ancestors 'none'");
    }
    reply.removeHeader("x-powered-by");
    return payload;
  });
}
