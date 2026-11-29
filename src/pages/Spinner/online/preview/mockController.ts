// UI PREVIEW ONLY (development). An in-memory stand-in for OnlineSpinnerController so the
// redesigned screen can be explored without a backend: no sockets, no IPC, no network, no real
// transactions. Rounds, results and balance here are fake sample data and never leave this window.

import type { OnlineSpinnerController, OnlineState } from "../../../../online/controller";
import type { BetDto, RoundHistoryItem, RoundHistoryRange, RoundSnapshot } from "../../../../../shared/protocol/index";
import { accountDayOf } from "../starlight/historyTime";

const OPEN_MS = 30_000;
const LOCK_MS = 2_000;
const SPIN_MS = 6_000;
const SETTLE_HOLD_MS = 5_000;
const START_BALANCE = 25_000;
const SAMPLE_GAP_MS = 15 * 60_000; // sample past rounds every 15 minutes
const SAMPLE_DAYS = 32;
const PREVIEW_TZ = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
})();

type Listener = () => void;

/** UUID-shaped mock round id (searchable like real ids). */
const mockRoundId = (rn: number) => `${((rn * 2654435761) >>> 0).toString(16).padStart(8, "0")}-0000-4000-8000-${String(rn).padStart(12, "0")}`;

export class PreviewController {
  private state: OnlineState;
  private listeners = new Set<Listener>();
  private timer = 0;
  private roundNo = 1041;
  private nextResult: number | null = null;
  private seq = 0;
  /** Mock settled-round history, newest first (sample data + rounds settled in this preview). */
  private past: RoundHistoryItem[] = [];
  /** Preview control: make history requests fail to show the error state. */
  historyFails = false;

  constructor() {
    this.state = {
      connection: "CONNECTED",
      terminal: { backendUrl: "ui-preview (offline)", machineIdDisplay: "PREVIEW", activated: true, machineName: "Preview Terminal" },
      machineName: "Preview Terminal",
      clockOffsetMs: 0,
      round: null,
      config: { configVersion: 1, ruleVersion: 1, multiplier: 9, numbers: { min: 1, max: 10 }, roundSeconds: OPEN_MS / 1000, minBet: 10, maxBetPerNumber: 5000, maxBetPerRound: 20000 },
      rules: { ruleVersion: 1, configVersion: 1, engine: "UI_PREVIEW_MOCK", title: "Rules (UI preview)", body: "UI preview: sample rounds with mock results. No real points, no server." },
      rulesAcceptedVersion: 1,
      player: { playerId: "preview", playerCode: "PREVIEW", displayName: "Preview Player" },
      balance: START_BALANCE,
      bets: [],
      history: [7, 2, 10, 5, 1, 8, 3],
      spin: null,
      settled: null,
      pendingRequests: 0,
      notice: null,
      busy: false,
    };
    this.seedHistory();
    this.openRound();
  }

  private seedHistory() {
    const now = Date.now();
    const count = Math.floor((SAMPLE_DAYS * 86_400_000) / SAMPLE_GAP_MS);
    let x = 7;
    for (let i = 0; i < count; i++) {
      x = (x * 1103515245 + 12345) % 2147483648; // fixed pseudo-random sample sequence
      const n = i < this.state.history.length ? this.state.history[i] : 1 + (x % 10);
      const at = now - 60_000 - i * SAMPLE_GAP_MS;
      const rn = this.roundNo - i;
      if (rn <= 0) break;
      this.past.push({ roundId: mockRoundId(rn), roundNumber: rn, winningNumber: n, settledAt: at, accountDay: accountDayOf(at, PREVIEW_TZ) });
    }
  }

  async roundHistory(p: { range: RoundHistoryRange | "recent"; cursor?: number; limit?: number; q?: string }) {
    await new Promise((r) => window.setTimeout(r, 350));
    if (this.historyFails) return { ok: false as const, code: "NETWORK_ERROR" };
    const limit = Math.min(100, Math.max(1, p.limit ?? 50));
    const days = p.range === "recent" ? null : p.range === "today" ? 1 : p.range === "7d" ? 7 : 30;
    const today = accountDayOf(Date.now(), PREVIEW_TZ);
    const [y, m, d] = today.split("-").map(Number);
    const fromDay = days ? new Date(Date.UTC(y, m - 1, d - (days - 1))).toISOString().slice(0, 10) : null;
    const q = p.q?.toLowerCase();
    const rows = this.past.filter(
      (it) =>
        (!fromDay || it.accountDay >= fromDay) &&
        (p.cursor === undefined || it.roundNumber < p.cursor) &&
        (!q || String(it.roundNumber).startsWith(q) || it.roundId.startsWith(q) || (q.length <= 2 && String(it.winningNumber) === q)),
    );
    const items = rows.slice(0, limit);
    return { ok: true as const, timeZone: PREVIEW_TZ, range: p.range, items, nextCursor: rows.length > limit ? items[items.length - 1].roundNumber : null };
  }

  // ---------- store ----------
  getState = (): OnlineState => this.state;
  subscribe = (fn: Listener): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  private set(patch: Partial<OnlineState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l());
  }
  serverNow(): number {
    return Date.now();
  }
  canBid(): boolean {
    const s = this.state;
    return s.connection === "CONNECTED" && !!s.player && s.round?.phase === "OPEN" && Date.now() < s.round.locksAt;
  }

  // ---------- lifecycle ----------
  start(): void {
    window.clearInterval(this.timer);
    this.timer = window.setInterval(() => this.tick(), 200);
  }
  stop(): void {
    window.clearInterval(this.timer);
    this.timer = 0;
  }

  private openRound() {
    const now = Date.now();
    this.roundNo += 1;
    const round: RoundSnapshot = {
      roundId: mockRoundId(this.roundNo),
      roundNumber: this.roundNo,
      phase: "OPEN",
      opensAt: now,
      locksAt: now + OPEN_MS,
      resolvesAt: now + OPEN_MS + LOCK_MS,
      spinStartAt: null,
      spinEndsAt: null,
      settledAt: null,
      winningNumber: null,
      seedCommitment: null,
      configVersion: 1,
      ruleVersion: 1,
    };
    this.set({ round, bets: [], spin: null });
  }

  private tick() {
    const r = this.state.round;
    if (!r || this.state.connection !== "CONNECTED") return;
    const now = Date.now();
    if (r.phase === "OPEN" && now >= r.locksAt) {
      this.set({ round: { ...r, phase: "LOCKED" }, bets: this.state.bets.filter((b) => b.status !== "CANCELLED") });
    } else if (r.phase === "LOCKED" && now >= r.resolvesAt) {
      const n = this.nextResult ?? 1 + Math.floor(Math.random() * 10);
      this.nextResult = null;
      const spinStartAt = now + 300;
      this.set({
        round: { ...r, phase: "SPINNING", winningNumber: n, spinStartAt, spinEndsAt: spinStartAt + SPIN_MS },
        spin: { roundId: r.roundId, winningNumber: n, spinStartAt, spinDurationMs: SPIN_MS },
        history: [n, ...this.state.history].slice(0, 10),
      });
    } else if (r.phase === "SPINNING" && r.spinEndsAt && now >= r.spinEndsAt + 300) {
      const n = r.winningNumber!;
      const wins = this.state.bets
        .filter((b) => b.status === "ACTIVE" && b.number === n)
        .map((b) => ({ betId: b.betId, number: n, points: b.points, winningPoints: b.points * 9 }));
      const won = wins.reduce((a, w) => a + w.winningPoints, 0);
      this.past.unshift({ roundId: r.roundId, roundNumber: r.roundNumber, winningNumber: n, settledAt: now, accountDay: accountDayOf(now, PREVIEW_TZ) });
      this.set({
        round: { ...r, phase: "SETTLED", settledAt: now },
        settled: { roundId: r.roundId, winningNumber: n, myWins: wins },
        bets: this.state.bets.map((b) => (b.status === "ACTIVE" ? { ...b, status: b.number === n ? "WON" : "LOST" } : b)),
        balance: (this.state.balance ?? 0) + won,
      });
    } else if (r.phase === "SETTLED" && r.settledAt && now >= r.settledAt + SETTLE_HOLD_MS) {
      this.openRound();
    }
  }

  // ---------- bids (mock, validated like the server would) ----------
  async placeBids(bids: { number: number; points: number }[]): Promise<number> {
    // Simulated server round-trip so pending/confirmed UI states are visible.
    this.set({ pendingRequests: this.state.pendingRequests + 1 });
    await new Promise((r) => window.setTimeout(r, 250));
    this.set({ pendingRequests: Math.max(0, this.state.pendingRequests - 1) });
    const cfg = this.state.config!;
    if (!this.canBid()) return this.fail("Bidding for that round has closed.");
    const total = bids.reduce((a, b) => a + b.points, 0);
    if (total > (this.state.balance ?? 0)) return this.fail("Not enough points.");
    const active = this.state.bets.filter((b) => b.status === "ACTIVE");
    const roundTotal = active.reduce((a, b) => a + b.points, 0) + total;
    for (const b of bids) {
      if (!Number.isInteger(b.points) || b.points < cfg.minBet) return this.fail("Enter whole points of at least the minimum bid.");
      const onNum = active.filter((x) => x.number === b.number).reduce((a, x) => a + x.points, 0) + b.points;
      if (onNum > cfg.maxBetPerNumber || roundTotal > cfg.maxBetPerRound) return this.fail("Bid limit reached for this round.");
    }
    const roundId = this.state.round!.roundId;
    const made: BetDto[] = bids.map((b) => ({ betId: `pb-${++this.seq}`, requestId: `pr-${this.seq}`, roundId, number: b.number, points: b.points, status: "ACTIVE", createdAt: Date.now() + this.seq }));
    this.set({ bets: [...this.state.bets, ...made], balance: (this.state.balance ?? 0) - total, notice: null });
    return made.length;
  }
  async cancel(betId: string): Promise<boolean> {
    const b = this.state.bets.find((x) => x.betId === betId && x.status === "ACTIVE");
    if (!b || !this.canBid()) return this.fail("That bid can no longer be changed.") > 0;
    this.set({ bets: this.state.bets.map((x) => (x.betId === betId ? { ...x, status: "CANCELLED" } : x)), balance: (this.state.balance ?? 0) + b.points });
    return true;
  }
  async clear(): Promise<boolean> {
    if (!this.canBid()) return this.fail("That bid can no longer be changed.") > 0;
    const refund = this.state.bets.filter((b) => b.status === "ACTIVE").reduce((a, b) => a + b.points, 0);
    this.set({ bets: this.state.bets.map((b) => (b.status === "ACTIVE" ? { ...b, status: "CANCELLED" } : b)), balance: (this.state.balance ?? 0) + refund });
    return true;
  }
  private fail(msg: string): number {
    this.set({ notice: msg });
    window.setTimeout(() => this.state.notice === msg && this.set({ notice: null }), 2500);
    return 0;
  }

  // ---------- account / misc (mock) ----------
  async login(): Promise<boolean> {
    this.set({ player: { playerId: "preview", playerCode: "PREVIEW", displayName: "Preview Player" }, balance: this.state.balance ?? START_BALANCE });
    return true;
  }
  async logout(): Promise<void> {
    this.set({ player: null, bets: [] });
  }
  acceptRules(): void {
    this.set({ rulesAcceptedVersion: 1 });
  }
  async loadRules(): Promise<void> {}
  async resync(): Promise<void> {}
  async verify(): Promise<{ ok: false; code: string }> {
    return { ok: false, code: "UI_PREVIEW" };
  }
  async activate(): Promise<boolean> {
    return true;
  }
  async activateWithLicense(): Promise<boolean> {
    return true;
  }
  async checkLicense(): Promise<void> {}

  // ---------- preview controls ----------
  lockNow() {
    const r = this.state.round;
    if (r?.phase === "OPEN") this.set({ round: { ...r, locksAt: Date.now(), resolvesAt: Date.now() + LOCK_MS } });
  }
  /** Lock now and land on `n` (or on one of the player's bid numbers for a guaranteed win). */
  spinTo(n: number | "win" | "lose") {
    const mine = [...new Set(this.state.bets.filter((b) => b.status === "ACTIVE").map((b) => b.number))];
    if (n === "win") n = mine.length ? mine[Math.floor(Math.random() * mine.length)] : 1 + Math.floor(Math.random() * 10);
    else if (n === "lose") {
      const free = Array.from({ length: 10 }, (_, i) => i + 1).filter((x) => !mine.includes(x));
      n = free.length ? free[Math.floor(Math.random() * free.length)] : 1;
    }
    this.nextResult = n;
    this.lockNow();
  }
  setConnection(c: OnlineState["connection"]) {
    this.set({ connection: c });
  }
  setBalance(v: number) {
    this.set({ balance: v });
  }
  placeSampleBids() {
    void this.placeBids([
      { number: 3, points: 100 },
      { number: 7, points: 500 },
      { number: 10, points: 50 },
    ]);
  }
}

export function asController(p: PreviewController): OnlineSpinnerController {
  return p as unknown as OnlineSpinnerController;
}
