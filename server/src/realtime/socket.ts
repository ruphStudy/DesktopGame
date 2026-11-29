import type { Server as HttpServer } from "node:http";
import { Server, type Socket } from "socket.io";
import {
  C2S,
  DASHBOARD_S2C,
  NAMESPACES,
  S2C,
  type Ack,
  type AuthRefreshReq,
  type AuthRefreshRes,
  type ClockPingReq,
  type ClockPingRes,
  type MachineStatusEvt,
  type PlayerAttachReq,
  type PlayerAttachRes,
  type PublicConfig,
  type SessionEndReason,
  type StateSyncRes,
  type BetPlaceReq,
  type BetCancelReq,
  type BetClearReq,
  type BetMutationRes,
  type BetStatusReq,
  type BetStatusRes,
  type ErrorCode,
  type RoundStateEvt,
} from "../../../shared/protocol/index.js";
import { cancelBid, clearBids, machinePlayerBids, placeBid, requestStatuses, type BidContext, type BidResult } from "../bids/service.js";
import { getCurrentRound, getRecentWinningNumbers, toSnapshot } from "../rounds/repo.js";
import type { RoundListener } from "../rounds/scheduler.js";
import { readCookie, resolveDashboardSession, SESSION_COOKIE, type DashboardUser } from "../auth/dashboardAuth.js";
import type { TerminalPrincipal, TerminalTokens } from "../auth/terminalTokens.js";
import { getActiveConfig } from "../config/service.js";
import type { Pool } from "../db/pool.js";
import { ApiError } from "../http/errors.js";
import { expireIdleSessions, getWallet, resolvePlayerSession, type PlayerSession } from "../players/service.js";
import { machineLicenseState } from "../licensing/service.js";
import type { RealtimeHub } from "./hub.js";

const LAST_SEEN_FLUSH_MS = 30_000;
const IDLE_SWEEP_MS = 60_000;
const DASHBOARD_RECHECK_MS = 60_000;

interface TerminalData {
  terminal: TerminalPrincipal;
  tokenExpiresAt: number;
  player: PlayerSession | null;
  playerToken: string | null;
}

type TSocket = Socket & { data: TerminalData };

export interface RealtimeDeps {
  pool: Pool;
  tokens: TerminalTokens;
  playerIdleMinutes: number;
  /** Sprint 11: periodically drop connected terminals whose license expired or was revoked. */
  enforceLicense?: boolean;
  log: { info: (o: object, m?: string) => void; warn: (o: object, m?: string) => void; error: (o: object, m?: string) => void };
}

function authError(code: string): Error {
  return Object.assign(new Error(code), { data: { code } });
}

function fail(code: string): { ok: false; code: never } {
  return { ok: false, code: code as never };
}

function toPublicConfig(c: NonNullable<Awaited<ReturnType<typeof getActiveConfig>>>): PublicConfig {
  return {
    configVersion: c.version,
    ruleVersion: c.ruleVersion,
    multiplier: c.config.multiplier,
    numbers: c.config.numbers,
    roundSeconds: c.config.timing.roundSeconds,
    minBet: c.config.limits.minBet,
    maxBetPerNumber: c.config.limits.maxBetPerNumber,
    maxBetPerRound: c.config.limits.maxBetPerRound,
  };
}

export interface RealtimeServer {
  io: Server;
  hub: RealtimeHub;
  roundListener: RoundListener;
  close: () => Promise<void>;
}

export async function attachSocketServer(httpServer: HttpServer, deps: RealtimeDeps): Promise<RealtimeServer> {
  const { pool, tokens, log } = deps;
  const io = new Server(httpServer, {
    serveClient: false,
    cors: { origin: false },
    pingInterval: 10_000, // heartbeat: Socket.IO ping/pong; dead connections drop within ~20 s
    pingTimeout: 10_000,
  });

  // Presence starts clean after a restart.
  await pool.query("UPDATE machines SET is_online = false WHERE is_online");

  const machineSockets = new Map<string, TSocket>();
  const bg = (p: Promise<unknown>) => void p.catch((err) => log.warn({ err: (err as Error).message }, "background query failed"));
  const terminalNs = io.of(NAMESPACES.terminal);
  const dashboardNs = io.of(NAMESPACES.dashboard);

  io.of("/").use((_s, next) => next(authError("NOT_AUTHENTICATED")));

  const emitMachineStatus = (machineId: string, operatorId: string, online: boolean) => {
    const evt: MachineStatusEvt = { machineId, operatorId, online, lastSeenAt: Date.now() };
    dashboardNs.to("dash:all").to(`dash:op:${operatorId}`).emit(DASHBOARD_S2C.machineStatus, evt);
  };

  const hub: RealtimeHub = {
    disconnectMachine(machineId, reason) {
      const s = machineSockets.get(machineId);
      if (!s) return;
      if (reason === "TERMINAL_DISABLED" || reason === "LICENSE_INVALID") s.emit(S2C.terminalDisabled, { reason });
      else s.emit(S2C.authExpired, { reason });
      s.disconnect(true);
    },
    playerSessionEnded(machineId, reason: SessionEndReason) {
      const s = machineSockets.get(machineId);
      if (!s || !s.data.player) return;
      s.data.player = null;
      s.data.playerToken = null;
      s.emit(S2C.sessionEnded, { reason });
    },
    isMachineOnline: (machineId) => machineSockets.has(machineId),
  };

  // ---------- /terminal ----------
  terminalNs.use(async (socket, next) => {
    try {
      const token = (socket.handshake.auth as { token?: unknown })?.token;
      if (typeof token !== "string") return next(authError("NOT_AUTHENTICATED"));
      const terminal = await tokens.authenticate(pool, token);
      socket.data = { terminal, tokenExpiresAt: terminal.expiresAt, player: null, playerToken: null } satisfies TerminalData;
      next();
    } catch (err) {
      next(authError(err instanceof ApiError ? err.code : "NOT_AUTHENTICATED"));
    }
  });

  terminalNs.on("connection", (raw) => {
    const socket = raw as TSocket;
    const s = socket;
    const { machineId, operatorId } = socket.data.terminal;

    const previous = machineSockets.get(machineId);
    if (previous && previous.id !== socket.id) {
      previous.emit(S2C.connectionReplaced, {});
      previous.disconnect(true);
    }
    machineSockets.set(machineId, socket);
    void s.join(`machine:${machineId}`);
    bg(pool.query("UPDATE machines SET is_online = true, last_seen_at = now() WHERE id = $1", [machineId]));
    emitMachineStatus(machineId, operatorId, true);
    log.info({ machineId }, "terminal connected");

    s.on(C2S.clockPing, (req: ClockPingReq, ack?: (r: ClockPingRes) => void) => {
      ack?.({ t0: Number(req?.t0) || 0, serverTime: Date.now() });
    });

    s.on(C2S.authRefresh, async (req: AuthRefreshReq, ack?: (r: Ack<AuthRefreshRes>) => void) => {
      try {
        const t = await tokens.authenticate(pool, String(req?.token ?? ""));
        if (t.machineId !== machineId) return ack?.(fail("NOT_AUTHENTICATED"));
        socket.data.tokenExpiresAt = t.expiresAt;
        ack?.({ ok: true, expiresAt: t.expiresAt });
      } catch (err) {
        ack?.(fail(err instanceof ApiError ? err.code : "NOT_AUTHENTICATED"));
      }
    });

    s.on(C2S.playerAttach, async (req: PlayerAttachReq, ack?: (r: Ack<PlayerAttachRes>) => void) => {
      try {
        const session = await resolvePlayerSession(pool, machineId, String(req?.sessionToken ?? ""), deps.playerIdleMinutes);
        socket.data.player = session;
        socket.data.playerToken = String(req.sessionToken);
        const wallet = await getWallet(pool, session.player.playerId, 0);
        ack?.({ ok: true, player: session.player, balance: wallet.balance });
      } catch (err) {
        ack?.(fail(err instanceof ApiError ? err.code : "SESSION_EXPIRED"));
      }
    });

    s.on(C2S.playerDetach, (_req: unknown, ack?: (r: Ack<object>) => void) => {
      socket.data.player = null;
      socket.data.playerToken = null;
      ack?.({ ok: true });
    });

    // Reconnect recovery: full snapshot (shared round + this terminal's own bets and balance).
    s.on(C2S.stateSync, async (_req: unknown, ack?: (r: Ack<StateSyncRes>) => void) => {
      try {
        const active = await getActiveConfig(pool);
        if (!active) return ack?.(fail("VALIDATION_FAILED"));
        let balance: number | null = null;
        if (socket.data.player && socket.data.playerToken) {
          try {
            await resolvePlayerSession(pool, machineId, socket.data.playerToken, deps.playerIdleMinutes);
            balance = (await getWallet(pool, socket.data.player.player.playerId, 0)).balance;
          } catch {
            socket.data.player = null;
            socket.data.playerToken = null;
          }
        }
        const round = await getCurrentRound(pool);
        const snapshot = round ? toSnapshot(round) : null;
        const myBets =
          round && socket.data.player ? await machinePlayerBids(pool, round.id, machineId, socket.data.player.player.playerId) : [];
        const history = await getRecentWinningNumbers(pool, 10);
        const lastResult =
          snapshot?.phase === "SETTLED" && snapshot.winningNumber !== null
            ? { roundId: snapshot.roundId, winningNumber: snapshot.winningNumber }
            : null;
        ack?.({
          ok: true,
          machine: { machineId, name: socket.data.terminal.name },
          player: socket.data.player?.player ?? null,
          round: snapshot,
          myBets,
          balance,
          lastResult,
          history,
          config: toPublicConfig(active),
          serverTime: Date.now(),
        });
      } catch (err) {
        log.error({ err, machineId }, "state:sync failed");
        ack?.(fail("VALIDATION_FAILED"));
      }
    });

    // ---- Bidding (player must be attached; session validated and touched on every request) ----
    const playerContext = async (): Promise<BidContext | ErrorCode> => {
      if (!socket.data.player || !socket.data.playerToken) return "PLAYER_REQUIRED";
      try {
        const session = await resolvePlayerSession(pool, machineId, socket.data.playerToken, deps.playerIdleMinutes);
        return { machineId, playerId: session.player.playerId, sessionId: session.sessionId };
      } catch {
        socket.data.player = null;
        socket.data.playerToken = null;
        return "SESSION_EXPIRED";
      }
    };

    const runBid = async (ack: ((r: Ack<BetMutationRes>) => void) | undefined, op: (ctx: BidContext) => Promise<BidResult>) => {
      try {
        const ctx = await playerContext();
        if (typeof ctx === "string") return ack?.(fail(ctx));
        const result = await op(ctx);
        if (!result.ok) return ack?.(fail(result.code));
        ack?.({ ok: true, ...result.res });
        s.emit(S2C.walletBalance, { balance: result.res.balance });
      } catch (err) {
        log.error({ err: (err as Error).message, machineId }, "bid request failed");
        ack?.(fail("VALIDATION_FAILED"));
      }
    };

    s.on(C2S.betPlace, (req: BetPlaceReq, ack?: (r: Ack<BetMutationRes>) => void) =>
      void runBid(ack, (ctx) =>
        placeBid(pool, ctx, { requestId: String(req?.requestId ?? ""), roundId: String(req?.roundId ?? ""), number: req?.number, points: req?.points }),
      ),
    );

    s.on(C2S.betCancel, (req: BetCancelReq, ack?: (r: Ack<BetMutationRes>) => void) =>
      void runBid(ack, (ctx) => cancelBid(pool, ctx, { requestId: String(req?.requestId ?? ""), betId: String(req?.betId ?? "") })),
    );

    s.on(C2S.betClear, (req: BetClearReq, ack?: (r: Ack<BetMutationRes>) => void) =>
      void runBid(ack, (ctx) => clearBids(pool, ctx, { requestId: String(req?.requestId ?? ""), roundId: String(req?.roundId ?? "") })),
    );

    // Unconfirmed-request recovery after reconnect (§7.6). Scoped to this machine.
    s.on(C2S.betStatus, async (req: BetStatusReq, ack?: (r: Ack<BetStatusRes>) => void) => {
      try {
        const ids = Array.isArray(req?.requestIds) ? req.requestIds.map(String) : [];
        ack?.({ ok: true, statuses: await requestStatuses(pool, machineId, ids) });
      } catch {
        ack?.(fail("VALIDATION_FAILED"));
      }
    });

    s.on("disconnect", (reason) => {
      if (machineSockets.get(machineId)?.id !== socket.id) return; // replaced by a newer connection
      machineSockets.delete(machineId);
      bg(pool.query("UPDATE machines SET is_online = false, last_seen_at = now() WHERE id = $1", [machineId]));
      emitMachineStatus(machineId, operatorId, false);
      log.info({ machineId, reason }, "terminal disconnected");
    });
  });

  // ---------- /dashboard ----------
  dashboardNs.use(async (socket, next) => {
    try {
      const user = await resolveDashboardSession(pool, readCookie(socket.handshake.headers.cookie, SESSION_COOKIE));
      if (!user) return next(authError("NOT_AUTHENTICATED"));
      socket.data = { user, token: readCookie(socket.handshake.headers.cookie, SESSION_COOKIE) };
      next();
    } catch {
      next(authError("NOT_AUTHENTICATED"));
    }
  });

  dashboardNs.on("connection", (socket) => {
    const user = socket.data.user as DashboardUser;
    void socket.join(user.role === "ADMIN" ? "dash:all" : `dash:op:${user.operatorId}`);
  });

  // ---------- Timers ----------
  // License expiry/revocation for already-connected terminals (REST and new sockets check on every call).
  const licenseTimer = setInterval(async () => {
    if (!deps.enforceLicense || machineSockets.size === 0) return;
    try {
      for (const machineId of [...machineSockets.keys()]) {
        const state = await machineLicenseState(pool, machineId);
        if (!state.valid) {
          log.warn({ machineId, reason: state.reason }, "terminal license no longer valid; disconnecting");
          hub.disconnectMachine(machineId, "LICENSE_INVALID");
        }
      }
    } catch (err) {
      log.warn({ err: (err as Error).message }, "license sweep failed");
    }
  }, 60_000);
  licenseTimer.unref();

  const lastSeenTimer = setInterval(() => {
    const now = Date.now();
    const alive: string[] = [];
    for (const [machineId, socket] of machineSockets) {
      if (socket.data.tokenExpiresAt <= now) {
        socket.emit(S2C.authExpired, { reason: "TOKEN_EXPIRED" });
        socket.disconnect(true);
      } else {
        alive.push(machineId);
      }
    }
    if (alive.length) {
      pool.query("UPDATE machines SET last_seen_at = now() WHERE id = ANY($1::uuid[])", [alive]).catch((err) =>
        log.warn({ err: (err as Error).message }, "last_seen flush failed"),
      );
    }
  }, LAST_SEEN_FLUSH_MS);

  const idleTimer = setInterval(() => {
    expireIdleSessions(pool, deps.playerIdleMinutes)
      .then((machines) => machines.forEach((m) => hub.playerSessionEnded(m, "IDLE_TIMEOUT")))
      .catch((err) => log.warn({ err: (err as Error).message }, "idle sweep failed"));
  }, IDLE_SWEEP_MS);

  const dashTimer = setInterval(async () => {
    for (const [, socket] of dashboardNs.sockets) {
      const user = await resolveDashboardSession(pool, socket.data.token).catch(() => null);
      if (!user) socket.disconnect(true);
    }
  }, DASHBOARD_RECHECK_MS);

  for (const t of [lastSeenTimer, idleTimer, dashTimer]) t.unref();

  // Shared round broadcasts: identical for every terminal; no bid data.
  const roundListener: RoundListener = {
    onTransition(round, previous) {
      const snapshot = toSnapshot(round);
      const evt: RoundStateEvt = { round: snapshot, serverTime: Date.now() };
      terminalNs.emit(S2C.roundState, evt);
      dashboardNs.emit(DASHBOARD_S2C.roundState, evt);
      if (previous === null) {
        terminalNs.emit(S2C.roundOpened, { roundId: round.id, roundNumber: round.roundNumber, opensAt: snapshot.opensAt, locksAt: snapshot.locksAt });
      } else if (round.phase === "LOCKED") {
        terminalNs.emit(S2C.roundLocked, { roundId: round.id });
      } else if (round.phase === "SPINNING" && snapshot.winningNumber !== null && snapshot.spinStartAt && snapshot.spinEndsAt) {
        terminalNs.emit(S2C.roundResult, {
          roundId: round.id,
          winningNumber: snapshot.winningNumber,
          spinStartAt: snapshot.spinStartAt,
          spinDurationMs: snapshot.spinEndsAt - snapshot.spinStartAt,
          ruleVersion: round.ruleVersion,
        });
      }
      if (round.phase === "SETTLED" && round.winningNumber !== null) {
        terminalNs.emit(S2C.historyUpdate, { latest: round.winningNumber });
        void emitSettled(round.id, round.winningNumber);
      }
    },
  };

  // Per-terminal settlement reveal at spin end: only this machine's attached player's wins and balance.
  async function emitSettled(roundId: string, winningNumber: number): Promise<void> {
    for (const [machineId, socket] of machineSockets) {
      try {
        const player = socket.data.player?.player ?? null;
        let myWins: { betId: string; number: number; points: number; winningPoints: number }[] = [];
        let balance: number | null = null;
        if (player) {
          const { rows } = await pool.query(
            `SELECT id, number, points, winning_points FROM bids
              WHERE round_id = $1 AND machine_id = $2 AND player_id = $3 AND status = 'WON' ORDER BY created_at`,
            [roundId, machineId, player.playerId],
          );
          myWins = rows.map((r) => ({ betId: r.id, number: r.number, points: r.points, winningPoints: r.winning_points }));
          balance = (await getWallet(pool, player.playerId, 0)).balance;
        }
        socket.emit(S2C.roundSettled, { roundId, winningNumber, myWins, balance });
        if (balance !== null) socket.emit(S2C.walletBalance, { balance });
      } catch (err) {
        log.warn({ err: (err as Error).message, machineId }, "round:settled emit failed");
      }
    }
  }

  return {
    io,
    hub,
    roundListener,
    close: async () => {
      clearInterval(lastSeenTimer);
      clearInterval(licenseTimer);
      clearInterval(idleTimer);
      clearInterval(dashTimer);
      // Drop sockets but leave the HTTP server to Fastify's own close().
      terminalNs.disconnectSockets(true);
      dashboardNs.disconnectSockets(true);
      io.engine.close();
      await pool.query("UPDATE machines SET is_online = false WHERE is_online").catch(() => undefined);
    },
  };
}
