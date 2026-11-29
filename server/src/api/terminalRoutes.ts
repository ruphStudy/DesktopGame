import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { bearerToken, type TerminalPrincipal, type TerminalTokens } from "../auth/terminalTokens.js";
import type { Pool } from "../db/pool.js";
import { Errors } from "../http/errors.js";
import { activateTerminal, verifyTerminalSecret } from "../machines/service.js";
import { getWallet, loginPlayer, logoutPlayer, resolvePlayerSession, type PlayerSession } from "../players/service.js";
import type { RealtimeHub } from "../realtime/hub.js";
import { getCurrentRound, toSnapshot } from "../rounds/repo.js";
import { verifyResult } from "../engine/result.js";
import { parsePayoutConfig } from "../config/schema.js";
import { strategyParams } from "../rounds/settlement.js";

declare module "fastify" {
  interface FastifyRequest {
    terminal?: TerminalPrincipal;
    playerSession?: PlayerSession;
  }
}

export const PLAYER_SESSION_HEADER = "x-player-session";

export interface TerminalRouteDeps {
  pool: Pool;
  tokens: TerminalTokens;
  hub: RealtimeHub;
  playerIdleMinutes: number;
  /** IANA zone for accounting days (ACCOUNTING_TZ); history days and times use it. */
  accountingTz?: string;
}

const HISTORY_DAYS = { today: 1, "7d": 7, "30d": 30 } as const;

/** Terminal-facing REST: activation, tokens, player login/logout, wallet, time. */
export function registerTerminalRoutes(app: FastifyInstance, deps: TerminalRouteDeps): void {
  const { pool, tokens, hub } = deps;

  const terminalGuard = async (req: FastifyRequest) => {
    const token = bearerToken(req.headers.authorization);
    if (!token) throw Errors.notAuthenticated();
    req.terminal = await tokens.authenticate(pool, token);
  };

  const playerGuard = async (req: FastifyRequest) => {
    await terminalGuard(req);
    const st = req.headers[PLAYER_SESSION_HEADER];
    if (typeof st !== "string" || !st) throw Errors.notAuthenticated();
    req.playerSession = await resolvePlayerSession(pool, req.terminal!.machineId, st, deps.playerIdleMinutes);
  };

  app.get("/api/v1/time", async () => ({ serverTime: Date.now() }));

  app.post("/api/v1/terminals/activate", async (req) => {
    const body = z
      .object({ machineCode: z.string().min(1).max(64), legacyMachineCode: z.string().min(1).max(64).optional(), activationCode: z.string().min(1).max(64) })
      .parse(req.body);
    return activateTerminal(pool, hub, body);
  });

  // Renewal = calling this again with the stored secret (Electron main process; the renderer only ever sees the token).
  app.post("/api/v1/terminals/token", async (req) => {
    const body = z.object({ terminalId: z.string().uuid(), terminalSecret: z.string().min(10).max(200) }).parse(req.body);
    const { machineId, secretVersion } = await verifyTerminalSecret(pool, body.terminalId, body.terminalSecret);
    return tokens.sign(machineId, secretVersion);
  });

  app.get("/api/v1/terminals/me", { preHandler: terminalGuard }, async (req) => {
    const t = req.terminal!;
    return { machineId: t.machineId, name: t.name, operatorId: t.operatorId, tokenExpiresAt: t.expiresAt, online: hub.isMachineOnline(t.machineId) };
  });

  app.get("/api/v1/rounds/current", { preHandler: terminalGuard }, async () => {
    const round = await getCurrentRound(pool);
    return { round: round ? toSnapshot(round) : null, serverTime: Date.now() };
  });

  // Published rules (active version) for terminals and dashboards (§4.5).
  app.get("/api/v1/spinner/rules", async () => {
    const { rows } = await pool.query(
      `SELECT r.version, r.config_version, r.title, r.body, r.published_at, c.config->>'resultEngine' AS engine
         FROM result_rules r JOIN payout_config c ON c.version = r.config_version WHERE r.is_active`,
    );
    if (!rows[0]) throw Errors.notFound("rules");
    const r = rows[0];
    return { ruleVersion: r.version, configVersion: r.config_version, engine: r.engine ?? "UNIFORM_RANDOM_V1", title: r.title, body: r.body, publishedAt: r.published_at };
  });

  // Settled-round history for the terminal (newest first, keyset-paged by round number).
  // range=recent ignores dates (latest N); today/7d/30d are accounting days in accountingTz.
  app.get("/api/v1/rounds/history", { preHandler: terminalGuard }, async (req) => {
    const q = z
      .object({
        range: z.enum(["recent", "today", "7d", "30d"]).default("today"),
        cursor: z.coerce.number().int().positive().optional(),
        limit: z.coerce.number().int().min(1).max(100).default(50),
        q: z.string().regex(/^[0-9a-fA-F-]{1,36}$/).optional(),
      })
      .parse(req.query);
    const tz = deps.accountingTz ?? "UTC";
    const days = q.range === "recent" ? null : HISTORY_DAYS[q.range];
    const { rows } = await pool.query(
      `SELECT id, round_number, winning_number, settled_at,
              to_char((settled_at AT TIME ZONE $1)::date, 'YYYY-MM-DD') AS account_day
         FROM rounds
        WHERE phase = 'SETTLED' AND winning_number IS NOT NULL
          AND ($2::int IS NULL OR settled_at >= ((((now() AT TIME ZONE $1)::date - ($2::int - 1))::timestamp) AT TIME ZONE $1))
          AND ($3::bigint IS NULL OR round_number < $3::bigint)
          AND ($4::text IS NULL OR round_number::text LIKE $4 || '%' OR id::text LIKE lower($4) || '%'
               OR (length($4) <= 2 AND winning_number::text = $4))
        ORDER BY round_number DESC
        LIMIT $5`,
      [tz, days, q.cursor ?? null, q.q ?? null, q.limit + 1],
    );
    const more = rows.length > q.limit;
    const items = rows.slice(0, q.limit).map((r) => ({
      roundId: r.id as string,
      roundNumber: Number(r.round_number),
      winningNumber: Number(r.winning_number),
      settledAt: new Date(r.settled_at).getTime(),
      accountDay: String(r.account_day),
    }));
    return { timeZone: tz, range: q.range, items, nextCursor: more ? items[items.length - 1].roundNumber : null };
  });

  // Public fairness check: seed revealed only after the round is SETTLED.
  app.get("/api/v1/rounds/:id/verification", async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { rows } = await pool.query(
      `SELECT r.id, r.round_number, r.phase, r.seed_commitment, rr.winning_number, rr.seed, rr.engine_id, rr.engine_version,
              rr.config_version, rr.rule_version, rr.total_bet, rr.total_payout, rr.winning_bids, rr.inputs,
              rr.analysis->'proof' AS proof, c.config
         FROM rounds r JOIN round_results rr ON rr.round_id = r.id JOIN payout_config c ON c.version = rr.config_version
        WHERE r.id = $1`,
      [id],
    );
    const r = rows[0];
    if (!r || r.phase !== "SETTLED") throw Errors.notFound("settled round");
    const cfg = parsePayoutConfig(r.config);
    const check = verifyResult({
      engineId: r.engine_id,
      roundId: r.id,
      seed: r.seed,
      commitment: r.seed_commitment,
      numbers: cfg.numbers,
      winningNumber: r.winning_number,
      analysisInput: r.inputs,
      strategy: strategyParams(cfg),
    });
    return {
      roundId: r.id,
      roundNumber: Number(r.round_number),
      engine: `${r.engine_id}@${r.engine_version}`,
      configVersion: r.config_version,
      ruleVersion: r.rule_version,
      seedCommitment: r.seed_commitment,
      seed: r.seed,
      winningNumber: r.winning_number,
      method: r.proof?.method ?? null,
      costs: r.proof?.costs ?? null, // strategy mode: published cost per number
      tieSet: r.proof?.tieSet ?? null,
      input: r.engine_id === "TARGET_BALANCED_V1" ? r.inputs : undefined, // machine-keyed snapshot, no player data
      totals: { bet: r.total_bet, payout: r.total_payout, winningBids: r.winning_bids },
      verification: check,
    };
  });

  app.post("/api/v1/players/login", { preHandler: terminalGuard }, async (req) => {
    const body = z.object({ playerCode: z.string().min(1).max(64), pin: z.string().min(1).max(16) }).parse(req.body);
    const res = await loginPlayer(pool, hub, req.terminal!, body);
    return { ...res, idleTimeoutSeconds: deps.playerIdleMinutes * 60 };
  });

  app.post("/api/v1/players/logout", { preHandler: playerGuard }, async (req) => {
    await logoutPlayer(pool, req.playerSession!.sessionId);
    return { ok: true };
  });

  app.get("/api/v1/players/me/wallet", { preHandler: playerGuard }, async (req) => getWallet(pool, req.playerSession!.player.playerId));
}
