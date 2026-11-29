// Online Spinner client state machine (Sprint 7). Framework-free so it can be
// driven by React (useOnlineSpinner) and exercised headless against a real backend.
// The client never generates results or keeps wallet accounting: everything shown
// comes from the server (snapshots, acks, events).

import { io, type Socket } from "socket.io-client";
import {
  C2S,
  S2C,
  type BetDto,
  type BetMutationRes,
  type BetStatusRes,
  type PlayerAttachRes,
  type PlayerInfo,
  type PublicConfig,
  type RoundResultEvt,
  type RoundSettledEvt,
  type RoundHistoryRange,
  type RoundHistoryRes,
  type RoundSnapshot,
  type RoundStateEvt,
  type SessionEndedEvt,
  type StateSyncRes,
  type WinDto,
} from "../../shared/protocol/index";

export type Result<T> = ({ ok: true } & T) | { ok: false; code: string; message?: string };

export interface TerminalStatusLike {
  backendUrl: string;
  machineIdDisplay: string;
  activated: boolean;
  machineName: string | null;
}

/** Main-process bridge (window.api.terminal) — the secret never crosses it. */
export interface TerminalBridge {
  getStatus(): Promise<TerminalStatusLike>;
  activate(code: string): Promise<Result<{ machineName: string }>>;
  getToken(force?: boolean): Promise<Result<{ token: string; expiresAt: number; refreshAfter: number }>>;
  request(op: string, args?: unknown): Promise<Result<any>>;
  // Sprint 9B (optional in older preloads)
  activateWithLicense?(): Promise<Result<{ machineName: string }>>;
  syncLicense?(): Promise<Result<{ updated: boolean; serverState: { valid: boolean; reason?: string } }>>;
}

export interface KeyValueStore {
  get(key: string): string | null;
  set(key: string, value: string | null): void;
}

export interface RulesDto {
  ruleVersion: number;
  configVersion: number;
  engine: string;
  title: string;
  body: string;
}

export type ConnectionPhase = "INIT" | "NEEDS_ACTIVATION" | "CONNECTING" | "CONNECTED" | "DISCONNECTED" | "TERMINAL_DISABLED" | "LICENSE_INVALID" | "REPLACED";

export interface SpinInfo {
  roundId: string;
  winningNumber: number;
  spinStartAt: number;
  spinDurationMs: number;
}

export interface OnlineState {
  connection: ConnectionPhase;
  terminal: TerminalStatusLike | null;
  machineName: string | null;
  clockOffsetMs: number;
  round: RoundSnapshot | null;
  config: PublicConfig | null;
  rules: RulesDto | null;
  rulesAcceptedVersion: number | null;
  player: PlayerInfo | null;
  balance: number | null;
  bets: BetDto[];
  history: number[];
  spin: SpinInfo | null;
  settled: { roundId: string; winningNumber: number; myWins: WinDto[] } | null;
  pendingRequests: number;
  notice: string | null;
  busy: boolean;
}

interface Pending {
  kind: "PLACE" | "CANCEL" | "CLEAR";
  roundId: string;
  payload: Record<string, unknown>;
}

const SESSION_KEY = "online.playerSession";
const RULES_KEY = "online.rulesAccepted";
const ACK_TIMEOUT_MS = 8000;

export const NOTICE_TEXT: Record<string, string> = {
  ROUND_EXPIRED: "Bidding for that round has closed.",
  ROUND_NOT_OPEN: "No round is open for bidding.",
  INSUFFICIENT_BALANCE: "Not enough points.",
  INVALID_POINTS: "Enter whole points of at least the minimum bid.",
  INVALID_NUMBER: "Choose a number from 1 to 10.",
  LIMIT_EXCEEDED: "Bid limit reached for this round.",
  BET_NOT_FOUND: "That bid can no longer be changed.",
  PLAYER_REQUIRED: "Log in to bid.",
  SESSION_EXPIRED: "Your session has ended. Please log in again.",
  INVALID_CREDENTIALS: "Player code or PIN is incorrect.",
  PLAYER_LOCKED: "Too many wrong PINs. Try again later or ask the operator.",
  NETWORK_ERROR: "Cannot reach the game server.",
  NOT_ACTIVATED: "This terminal needs activation.",
  ACTIVATION_INVALID: "Activation code is invalid or expired.",
  TERMINAL_DISABLED: "This terminal has been disabled by the administrator.",
  TIMEOUT: "The server did not respond in time.",
  LICENSE_INVALID: "This machine's license is not valid on the game server (expired, revoked or reassigned). Renew it, then press Check license.",
  LICENSE_ACTIVATION_INVALID: "The installed license is not registered for this machine on the game server.",
  ACTIVATION_CODE_REQUIRED: "This machine was activated before. Enter an activation code from the operator dashboard.",
  NO_LICENSE: "No license is installed on this machine.",
};

function uuid(): string {
  return globalThis.crypto.randomUUID();
}

export class OnlineSpinnerController {
  private state: OnlineState = {
    connection: "INIT",
    terminal: null,
    machineName: null,
    clockOffsetMs: 0,
    round: null,
    config: null,
    rules: null,
    rulesAcceptedVersion: null,
    player: null,
    balance: null,
    bets: [],
    history: [],
    spin: null,
    settled: null,
    pendingRequests: 0,
    notice: null,
    busy: false,
  };
  private listeners = new Set<() => void>();
  private socket: Socket | null = null;
  private sessionToken: string | null = null;
  private pending = new Map<string, Pending>();
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private clockTimer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;

  constructor(
    private readonly bridge: TerminalBridge,
    private readonly store: KeyValueStore,
    private readonly socketFactory: (url: string, opts: Parameters<typeof io>[1]) => Socket = (url, opts) => io(url, opts),
  ) {
    this.sessionToken = store.get(SESSION_KEY);
    const accepted = store.get(RULES_KEY);
    this.state.rulesAcceptedVersion = accepted ? Number(accepted) : null;
  }

  // ---------- store plumbing ----------
  getState = (): OnlineState => this.state;
  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  private set(patch: Partial<OnlineState>): void {
    this.state = { ...this.state, ...patch, pendingRequests: this.pending.size };
    this.listeners.forEach((l) => l());
  }
  private notice(code: string | null): void {
    this.set({ notice: code ? NOTICE_TEXT[code] ?? code : null });
  }
  serverNow(): number {
    return Date.now() + this.state.clockOffsetMs;
  }
  canBid(): boolean {
    const s = this.state;
    return (
      s.connection === "CONNECTED" &&
      !!s.player &&
      !!s.round &&
      s.round.phase === "OPEN" &&
      this.serverNow() < s.round.locksAt &&
      s.rules !== null &&
      s.rulesAcceptedVersion === s.rules.ruleVersion
    );
  }

  // ---------- lifecycle ----------
  async start(): Promise<void> {
    this.stopped = false;
    const terminal = await this.bridge.getStatus();
    this.set({ terminal, machineName: terminal.machineName });
    void this.loadRules();
    if (!terminal.activated) return this.set({ connection: "NEEDS_ACTIVATION" });
    void this.bridge.syncLicense?.(); // picks up a renewed license in the background
    this.connect();
  }

  /** Sprint 9B: first activation with the installed machine license (no manual code). */
  async activateWithLicense(): Promise<boolean> {
    if (!this.bridge.activateWithLicense) return false;
    this.set({ busy: true });
    const res = await this.bridge.activateWithLicense();
    this.set({ busy: false });
    if (!res.ok) {
      this.notice(res.code);
      return false;
    }
    this.notice(null);
    const terminal = await this.bridge.getStatus();
    this.set({ terminal, machineName: res.machineName, connection: "CONNECTING" });
    this.connect();
    return true;
  }

  /** Sprint 9B: installs a renewal from the server and reconnects once the server license is valid. */
  async checkLicense(): Promise<void> {
    if (!this.bridge.syncLicense) return;
    this.set({ busy: true });
    const res = await this.bridge.syncLicense();
    this.set({ busy: false });
    if (!res.ok) return this.notice(res.code);
    if (!res.serverState.valid) return this.notice("LICENSE_INVALID");
    this.notice(null);
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    if (this.clockTimer) clearInterval(this.clockTimer);
    this.socket?.removeAllListeners();
    this.socket?.disconnect();
    this.socket = null;
  }

  async activate(code: string): Promise<boolean> {
    this.set({ busy: true });
    const res = await this.bridge.activate(code.trim());
    this.set({ busy: false });
    if (!res.ok) {
      this.notice(res.code);
      return false;
    }
    this.notice(null);
    const terminal = await this.bridge.getStatus();
    this.set({ terminal, machineName: res.machineName, connection: "CONNECTING" });
    this.connect();
    return true;
  }

  private connect(): void {
    if (this.stopped) return;
    this.socket?.removeAllListeners();
    this.socket?.disconnect();
    this.set({ connection: "CONNECTING" });
    const url = (this.state.terminal?.backendUrl ?? "") + "/terminal";
    const socket = this.socketFactory(url, {
      transports: ["websocket"],
      reconnectionDelay: 1000,
      reconnectionDelayMax: 10000,
      // Called on every (re)connect: always a fresh token from the main process.
      auth: (cb: (data: object) => void) => {
        void this.bridge.getToken().then((t) => {
          if (t.ok) {
            this.scheduleRefresh(t.refreshAfter);
            cb({ token: t.token });
          } else {
            this.onTokenFailure(t.code);
            cb({});
          }
        });
      },
    });
    this.socket = socket;

    socket.on("connect", () => void this.onConnected());
    socket.on("disconnect", (reason) => {
      if (this.stopped) return;
      if (["REPLACED", "TERMINAL_DISABLED", "NEEDS_ACTIVATION", "LICENSE_INVALID"].includes(this.state.connection)) return;
      this.set({ connection: "DISCONNECTED" });
      // Server-initiated disconnects (e.g. expired token) are not retried by Socket.IO itself.
      if (reason === "io server disconnect") setTimeout(() => socket.connect(), 1000);
    });
    socket.on("connect_error", (err) => {
      const code = (err as Error & { data?: { code?: string } }).data?.code ?? err.message;
      if (code === "TERMINAL_DISABLED" || code === "LICENSE_INVALID") return this.onTokenFailure(code);
      if (this.state.connection !== "NEEDS_ACTIVATION") this.set({ connection: "DISCONNECTED" });
    });
    socket.on(S2C.roundState, (e: RoundStateEvt) => this.onRound(e.round));
    socket.on(S2C.roundResult, (e: RoundResultEvt) => this.set({ spin: { ...e } }));
    socket.on(S2C.roundSettled, (e: RoundSettledEvt) => this.onSettled(e));
    socket.on(S2C.walletBalance, (e: { balance: number }) => this.set({ balance: e.balance }));
    socket.on(S2C.historyUpdate, (e: { latest: number }) => this.set({ history: [e.latest, ...this.state.history].slice(0, 10) }));
    socket.on(S2C.sessionEnded, (e: SessionEndedEvt) => {
      this.setSession(null);
      this.set({ player: null, balance: null, bets: [] });
      this.notice(e.reason === "IDLE_TIMEOUT" ? "SESSION_EXPIRED" : "SESSION_EXPIRED");
    });
    // Revoked: confirm with the server (bypassing the token cache) so main wipes the stale credentials.
    socket.on(S2C.terminalDisabled, (e?: { reason?: string }) => {
      if (e?.reason === "LICENSE_INVALID") return this.onTokenFailure("LICENSE_INVALID");
      void this.bridge.getToken(true).then((t) => this.onTokenFailure(t.ok ? "TERMINAL_DISABLED" : t.code === "NETWORK_ERROR" ? "TERMINAL_DISABLED" : t.code));
    });
    socket.on(S2C.connectionReplaced, () => {
      this.set({ connection: "REPLACED" });
      socket.disconnect();
    });
  }

  private onTokenFailure(code: string): void {
    if (code === "NOT_ACTIVATED" || code === "TERMINAL_DISABLED" || code === "LICENSE_INVALID") {
      this.socket?.disconnect();
      this.setSession(null);
      const connection = code === "NOT_ACTIVATED" ? "NEEDS_ACTIVATION" : code;
      this.set({ connection, player: null, balance: null });
      this.notice(code);
      void this.bridge.getStatus().then((terminal) => this.set({ terminal }));
    }
  }

  private scheduleRefresh(refreshAfter: number): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    const delay = Math.max(5000, refreshAfter - Date.now() + 1000);
    this.refreshTimer = setTimeout(async () => {
      const t = await this.bridge.getToken();
      if (!t.ok) return this.onTokenFailure(t.code);
      this.scheduleRefresh(t.refreshAfter);
      this.socket?.emit(C2S.authRefresh, { token: t.token }, () => undefined);
    }, delay);
  }

  private ask<T>(event: string, payload: unknown): Promise<Result<T>> {
    const s = this.socket;
    if (!s || !s.connected) return Promise.resolve({ ok: false, code: "NETWORK_ERROR" });
    return new Promise((resolve) =>
      s.timeout(ACK_TIMEOUT_MS).emit(event, payload, (err: unknown, res: Result<T>) => resolve(err ? { ok: false, code: "TIMEOUT" } : res)),
    );
  }

  private async syncClock(): Promise<void> {
    let best: { rtt: number; offset: number } | null = null;
    for (let i = 0; i < 5; i++) {
      const t0 = Date.now();
      const r = await this.ask<{ t0: number; serverTime: number }>(C2S.clockPing, { t0 });
      const t1 = Date.now();
      const res = r as unknown as { t0?: number; serverTime?: number };
      if (typeof res.serverTime !== "number") continue;
      const rtt = t1 - t0;
      const offset = res.serverTime - (t0 + t1) / 2;
      if (!best || rtt < best.rtt) best = { rtt, offset };
    }
    if (best) this.set({ clockOffsetMs: Math.round(best.offset) });
  }

  private async onConnected(): Promise<void> {
    await this.syncClock();
    if (this.clockTimer) clearInterval(this.clockTimer);
    this.clockTimer = setInterval(() => void this.syncClock(), 30000);
    if (this.sessionToken) {
      const a = await this.ask<PlayerAttachRes>(C2S.playerAttach, { sessionToken: this.sessionToken });
      if (a.ok) this.set({ player: a.player, balance: a.balance });
      else {
        this.setSession(null);
        this.set({ player: null, balance: null });
      }
    }
    await this.resync();
    this.set({ connection: "CONNECTED" });
    await this.recoverPending();
  }

  /** Full snapshot from the server: round, own bets, balance, history, config. */
  async resync(): Promise<void> {
    const r = await this.ask<StateSyncRes>(C2S.stateSync, {});
    if (!r.ok) return;
    const spin =
      r.round && (r.round.phase === "SPINNING" || r.round.phase === "SETTLED") && r.round.winningNumber !== null && r.round.spinStartAt && r.round.spinEndsAt
        ? { roundId: r.round.roundId, winningNumber: r.round.winningNumber, spinStartAt: r.round.spinStartAt, spinDurationMs: r.round.spinEndsAt - r.round.spinStartAt }
        : null;
    this.set({
      machineName: r.machine.name,
      round: r.round,
      config: r.config,
      player: r.player,
      balance: r.balance,
      bets: r.myBets,
      history: r.history,
      spin,
    });
    if (r.round && this.state.rules?.ruleVersion !== r.round.ruleVersion) void this.loadRules();
  }

  /** Unconfirmed requests after reconnect: confirmed → keep; rejected → report; unknown → resend only if its round is still open. */
  private async recoverPending(): Promise<void> {
    if (this.pending.size === 0) return;
    const ids = [...this.pending.keys()];
    const r = await this.ask<BetStatusRes>(C2S.betStatus, { requestIds: ids });
    if (!r.ok) return;
    let changed = false;
    for (const st of r.statuses) {
      const p = this.pending.get(st.requestId);
      if (!p) continue;
      if (st.state === "CONFIRMED") {
        this.pending.delete(st.requestId);
        changed = true;
      } else if (st.state === "REJECTED") {
        this.pending.delete(st.requestId);
        this.notice(st.code);
      } else {
        const round = this.state.round;
        const stillOpen = round && round.roundId === p.roundId && round.phase === "OPEN" && this.serverNow() < round.locksAt;
        if (stillOpen) {
          void this.send(st.requestId, p); // same requestId: idempotent on the server
        } else {
          this.pending.delete(st.requestId); // never resubmit to an expired round
          this.notice("ROUND_EXPIRED");
        }
      }
    }
    if (changed) await this.resync();
    this.set({});
  }

  private onRound(round: RoundSnapshot): void {
    const prev = this.state.round;
    const newRound = !prev || prev.roundId !== round.roundId;
    this.set({
      round,
      ...(newRound ? { bets: [], spin: null, settled: null } : {}),
    });
    if (newRound && this.state.rules?.ruleVersion !== round.ruleVersion) void this.loadRules();
  }

  private onSettled(e: RoundSettledEvt): void {
    const wins = new Map(e.myWins.map((w) => [w.betId, w]));
    this.set({
      settled: { roundId: e.roundId, winningNumber: e.winningNumber, myWins: e.myWins },
      balance: e.balance ?? this.state.balance,
      bets: this.state.bets.map((b) =>
        b.roundId !== e.roundId || b.status === "CANCELLED" ? b : { ...b, status: wins.has(b.betId) ? "WON" : "LOST" },
      ),
    });
  }

  // ---------- rules ----------
  async loadRules(): Promise<void> {
    const r = await this.bridge.request("rules");
    if (r.ok) this.set({ rules: { ruleVersion: r.ruleVersion, configVersion: r.configVersion, engine: r.engine, title: r.title, body: r.body } });
  }
  acceptRules(): void {
    const v = this.state.rules?.ruleVersion ?? null;
    if (v === null) return;
    this.store.set(RULES_KEY, String(v));
    this.set({ rulesAcceptedVersion: v });
  }
  /** Settled-round history (server-paged, accounting timezone). Read-only. */
  roundHistory(params: { range: RoundHistoryRange | "recent"; cursor?: number; limit?: number; q?: string }): Promise<Result<RoundHistoryRes>> {
    return this.bridge.request("roundHistory", params);
  }

  verify(roundId: string): Promise<Result<any>> {
    return this.bridge.request("verification", { roundId });
  }

  // ---------- player ----------
  private setSession(token: string | null): void {
    this.sessionToken = token;
    this.store.set(SESSION_KEY, token);
  }

  async login(playerCode: string, pin: string): Promise<boolean> {
    this.set({ busy: true });
    const r = await this.bridge.request("playerLogin", { playerCode: playerCode.trim(), pin });
    this.set({ busy: false });
    if (!r.ok) {
      this.notice(r.code);
      return false;
    }
    this.setSession(r.sessionToken);
    this.set({ player: r.player, balance: r.balance });
    this.notice(null);
    const a = await this.ask<PlayerAttachRes>(C2S.playerAttach, { sessionToken: r.sessionToken });
    if (a.ok) this.set({ player: a.player, balance: a.balance });
    await this.resync();
    return true;
  }

  async logout(): Promise<void> {
    if (this.sessionToken) await this.bridge.request("playerLogout", { sessionToken: this.sessionToken });
    await this.ask(C2S.playerDetach, {});
    this.setSession(null);
    this.set({ player: null, balance: null, bets: [] });
  }

  // ---------- bids ----------
  async placeBids(bids: { number: number; points: number }[]): Promise<number> {
    const round = this.state.round;
    if (!round || !this.canBid()) {
      this.notice(this.state.player ? "ROUND_EXPIRED" : "PLAYER_REQUIRED");
      return 0;
    }
    const results = await Promise.all(
      bids.map((b) => this.send(uuid(), { kind: "PLACE", roundId: round.roundId, payload: { number: b.number, points: b.points } })),
    );
    return results.filter(Boolean).length;
  }

  async cancel(betId: string): Promise<boolean> {
    const round = this.state.round;
    if (!round || !this.canBid()) return false;
    return this.send(uuid(), { kind: "CANCEL", roundId: round.roundId, payload: { betId } });
  }

  async clear(): Promise<boolean> {
    const round = this.state.round;
    if (!round || !this.canBid()) return false;
    return this.send(uuid(), { kind: "CLEAR", roundId: round.roundId, payload: {} });
  }

  private async send(requestId: string, p: Pending): Promise<boolean> {
    this.pending.set(requestId, p);
    this.set({});
    const event = p.kind === "PLACE" ? C2S.betPlace : p.kind === "CANCEL" ? C2S.betCancel : C2S.betClear;
    const r = await this.ask<BetMutationRes>(event, { requestId, roundId: p.roundId, ...p.payload });
    if (!r.ok && (r.code === "TIMEOUT" || r.code === "NETWORK_ERROR")) {
      this.set({}); // stays pending: resolved by bet:status after reconnect
      return false;
    }
    this.pending.delete(requestId);
    if (!r.ok) {
      this.notice(r.code);
      this.set({});
      return false;
    }
    let bets = this.state.bets;
    if (r.bet) bets = [...bets.filter((b) => b.betId !== r.bet!.betId), r.bet].filter((b) => b.status !== "CANCELLED");
    if (r.cancelled) {
      const gone = new Set(r.cancelled.map((b) => b.betId));
      bets = bets.filter((b) => !gone.has(b.betId));
    }
    this.set({ bets, balance: r.balance });
    return true;
  }
}
