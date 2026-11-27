import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { bearerToken, type TerminalPrincipal, type TerminalTokens } from "../auth/terminalTokens.js";
import type { Pool } from "../db/pool.js";
import { Errors } from "../http/errors.js";
import { activateTerminal, verifyTerminalSecret } from "../machines/service.js";
import { getWallet, loginPlayer, logoutPlayer, resolvePlayerSession, type PlayerSession } from "../players/service.js";
import type { RealtimeHub } from "../realtime/hub.js";
import { getCurrentRound, toSnapshot } from "../rounds/repo.js";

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
}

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
    const body = z.object({ machineCode: z.string().min(1).max(64), activationCode: z.string().min(1).max(64) }).parse(req.body);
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
