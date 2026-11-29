import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import GlowText from "../../../components/GlowText";
import NeonButton from "../../../components/NeonButton";
import NeonPanel from "../../../components/NeonPanel";
import spinnerBackground from "../../../assets/GMbackground.png";
import hostImg from "../../../assets/online-spinner/host.webp";
import wheelStandImg from "../../../assets/online-spinner/wheel-stand.webp";
import wheelPointerImg from "../../../assets/online-spinner/wheel-pointer.webp";
import { loadSetting, saveSetting } from "../../../game-engine/services/persistenceService";
import { ONLINE_SETTING_KEYS } from "../../../online/config";
import { useControllerState, useOnlineSpinner } from "../../../online/useOnlineSpinner";
import type { OnlineSpinnerController, OnlineState } from "../../../online/controller";
import { colorOf, createWheel, segmentFor, type WheelHandle } from "./starlight/wheel";
import HistoryPopup from "./starlight/HistoryPopup";
import { accountDayOf, shortDateTimeOf, timeOf } from "./starlight/historyTime";
import type { RoundHistoryItem } from "../../../../shared/protocol/index";
import { createFx, fmt, short, type FxHandle } from "./starlight/fx";
import { setSoundEnabled as setSlSound, snd, unlockAudio } from "./starlight/sound";
import "../../../online/online.css";
import "./starlight/starlight.css";

// Online Spinner: "Starlight" stage redesign, driven entirely by the server. No local results,
// timers, wallet or settlement. Activation, login, rules and history overlays are unchanged.

const BID_NUMBERS = Array.from({ length: 10 }, (_, i) => i + 1);
const MIN_ANIMATION_MS = 1000;
const STALE_CELEBRATION_MS = 3000;

function OnlineSpinner() {
  const navigate = useNavigate();
  const controller = useOnlineSpinner();
  const state = useControllerState(controller);

  if (!controller || !state) {
    return (
      <div className="spinner-page online-center" style={{ backgroundImage: `url(${spinnerBackground})` }}>
        <NeonPanel className="online-card">
          <GlowText as="h2" color="blue">Online mode unavailable</GlowText>
          <p>This build has no online terminal bridge. Restart the desktop app.</p>
          <NeonButton color="blue" onClick={() => navigate("/home")}>Back to Home</NeonButton>
        </NeonPanel>
      </div>
    );
  }
  if (state.connection === "NEEDS_ACTIVATION" || state.connection === "TERMINAL_DISABLED" || state.connection === "LICENSE_INVALID" || state.connection === "INIT") {
    return <ActivationScreen controller={controller} state={state} onBack={() => navigate("/home")} />;
  }
  return <OnlineGame controller={controller} state={state} onBack={() => navigate("/home")} onSettings={() => navigate("/settings")} />;
}

// ---------------------------------------------------------------------------

function ActivationScreen({ controller, state, onBack }: { controller: OnlineSpinnerController; state: OnlineState; onBack: () => void }) {
  const [code, setCode] = useState("");
  return (
    <div className="spinner-page online-center" style={{ backgroundImage: `url(${spinnerBackground})` }}>
      <NeonPanel className="online-card">
        <GlowText as="h2" color="blue">Activate this terminal</GlowText>
        {state.connection === "INIT" ? (
          <p>Checking terminal…</p>
        ) : (
          <>
            {state.connection === "TERMINAL_DISABLED" && <p className="online-error">This terminal was disabled. Ask the administrator for a new activation code.</p>}
            {state.connection === "LICENSE_INVALID" && <p className="online-error">This machine's license is not valid on the game server. Ask the administrator to renew it.</p>}
            <dl className="online-kv">
              <dt>Machine ID</dt>
              <dd>{state.terminal?.machineIdDisplay}</dd>
              <dt>Game server</dt>
              <dd>{state.terminal?.backendUrl}</dd>
            </dl>
            {state.connection === "LICENSE_INVALID" ? (
              <div className="online-actions">
                <NeonButton color="gold" disabled={state.busy} onClick={() => void controller.checkLicense()}>
                  {state.busy ? "Checking…" : "Check license"}
                </NeonButton>
              </div>
            ) : (
              state.connection === "NEEDS_ACTIVATION" && (
                <div className="online-actions">
                  <NeonButton color="gold" disabled={state.busy} onClick={() => void controller.activateWithLicense()}>
                    {state.busy ? "Activating…" : "Activate with this machine's license"}
                  </NeonButton>
                </div>
              )
            )}
            <p className="online-hint">Or use an activation code from the operator dashboard:</p>
            <label className="online-field">
              Activation code
              <input className="input" value={code} placeholder="XXXX-XXXX-XXXX" onChange={(e) => setCode(e.target.value)} />
            </label>
            {state.notice && <p className="online-error">{state.notice}</p>}
            <div className="online-actions">
              <NeonButton color="purple" disabled={state.busy || code.trim().length < 4} onClick={() => void controller.activate(code)}>
                {state.busy ? "Activating…" : "Activate"}
              </NeonButton>
              <NeonButton color="blue" onClick={onBack}>Back to Home</NeonButton>
            </div>
            <p className="online-hint">Change the game server address in Settings.</p>
          </>
        )}
      </NeonPanel>
    </div>
  );
}


// ---------------------------------------------------------------------------
// Starlight stage (redesign). Server-authoritative: every bid, cancel and clear goes through the
// controller; the wheel only animates to the server's winning number at the server's spin time.

function useServerCountdown(controller: OnlineSpinnerController, state: OnlineState): number {
  const [now, setNow] = useState(() => controller.serverNow());
  useEffect(() => {
    const id = window.setInterval(() => setNow(controller.serverNow()), 250);
    return () => window.clearInterval(id);
  }, [controller]);
  const r = state.round;
  if (!r || r.phase !== "OPEN") return 0;
  return Math.max(0, Math.ceil((r.locksAt - now) / 1000));
}

const STAGE_W = 1280;
const STAGE_H = 720;
const MAX_AMOUNT_DIGITS = 9;
const HISTORY_ROWS = 5;
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

export function OnlineGame({
  controller,
  state,
  onBack,
  onSettings,
}: {
  controller: OnlineSpinnerController;
  state: OnlineState;
  onBack: () => void;
  onSettings: () => void;
}) {
  const remainingSeconds = useServerCountdown(controller, state);
  const canBid = controller.canBid() && remainingSeconds > 0;

  // ---- Sound (existing persisted online setting) ----
  const [soundEnabled, setSoundEnabled] = useState(true);
  useEffect(() => {
    void loadSetting(ONLINE_SETTING_KEYS.soundEnabled).then((v) => {
      if (v !== null) setSoundEnabled(v === "true");
    });
  }, []);
  useEffect(() => setSlSound(soundEnabled), [soundEnabled]);
  const toggleSound = () => {
    const next = !soundEnabled;
    setSoundEnabled(next);
    void saveSetting(ONLINE_SETTING_KEYS.soundEnabled, String(next));
  };

  const [rulesOpen, setRulesOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const closeHistory = useCallback(() => setHistoryOpen(false), []);
  const rulesNeedAcceptance = state.rules !== null && state.rulesAcceptedVersion !== state.rules.ruleVersion;
  useEffect(() => {
    if (rulesNeedAcceptance) setRulesOpen(true);
  }, [rulesNeedAcceptance]);

  // ---- Stage, wheel and particles (imperative, cleaned up on unmount) ----
  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const wheelBoxRef = useRef<HTMLDivElement>(null);
  const fxCanvasRef = useRef<HTMLCanvasElement>(null);
  const balRef = useRef<HTMLSpanElement>(null);
  const medalRef = useRef<HTMLDivElement>(null);
  const wheelRef = useRef<WheelHandle | null>(null);
  const fxRef = useRef<FxHandle | null>(null);
  const scaleRef = useRef(1);
  const timersRef = useRef<number[]>([]);
  const later = (fn: () => void, ms: number) => {
    timersRef.current.push(window.setTimeout(fn, ms));
  };

  useEffect(() => {
    const root = rootRef.current, stage = stageRef.current, box = wheelBoxRef.current, cv = fxCanvasRef.current, bal = balRef.current;
    if (!root || !stage || !box || !cv || !bal) return;
    const fit = () => {
      const s = Math.min(root.clientWidth / STAGE_W, root.clientHeight / STAGE_H) || 1;
      scaleRef.current = s;
      stage.style.transform = `translate(-50%, -50%) scale(${s})`;
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(root);
    const wheel = createWheel(box, wheelPointerImg);
    const fx = createFx(cv, bal, () => snd.coin(), STAGE_W, STAGE_H);
    wheelRef.current = wheel;
    fxRef.current = fx;
    let alive = true;
    document.fonts?.load(`60px "Lilita One"`).then(() => alive && wheel.redraw()).catch(() => {});
    const timers = timersRef.current;
    return () => {
      alive = false;
      ro.disconnect();
      wheel.destroy();
      fx.destroy();
      wheelRef.current = null;
      fxRef.current = null;
      timers.forEach((t) => window.clearTimeout(t));
      timers.length = 0;
    };
  }, []);

  useEffect(() => fxRef.current?.setBalance(state.balance), [state.balance]);

  const stagePos = (el: Element) => {
    const a = el.getBoundingClientRect();
    const b = stageRef.current!.getBoundingClientRect();
    const s = scaleRef.current;
    return { x: (a.left + a.width / 2 - b.left) / s, y: (a.top + a.height / 2 - b.top) / s };
  };

  // ---- Toast / banner / hit highlight ----
  const [toastMsg, setToastMsg] = useState("");
  const [toastOn, setToastOn] = useState(false);
  const toastTimer = useRef(0);
  const toast = (m: string) => {
    setToastMsg(m);
    setToastOn(true);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToastOn(false), 2300);
  };
  useEffect(() => () => window.clearTimeout(toastTimer.current), []);
  useEffect(() => {
    if (state.notice) toast(state.notice);
  }, [state.notice]);
  const [banner, setBanner] = useState<{ title: string; sub: string; k: number } | null>(null);
  const [hit, setHit] = useState<{ n: number; k: number } | null>(null);
  const shakeMedal = () => {
    const m = medalRef.current;
    if (!m) return;
    m.classList.remove("shake");
    void m.offsetWidth;
    m.classList.add("shake");
  };

  // ---- Wheel: animate only the server's number, timed by server start/duration ----
  const [revealedRoundId, setRevealedRoundId] = useState<string | null>(null);
  const [isSpinning, setIsSpinning] = useState(false);
  const celebratedRef = useRef<string | null>(null);
  const spinRef = useRef(state.spin);
  spinRef.current = state.spin;
  const spinRoundId = state.spin?.roundId ?? null;

  useEffect(() => {
    const spin = spinRef.current;
    if (!spin) return;
    const idx = segmentFor(spin.winningNumber);
    let live = true;
    const startIn = Math.max(0, spin.spinStartAt - controller.serverNow());
    const timer = window.setTimeout(() => {
      const wheel = wheelRef.current;
      if (!wheel || !live) return;
      const remaining = spin.spinStartAt + spin.spinDurationMs - controller.serverNow();
      if (remaining >= MIN_ANIMATION_MS) {
        snd.start();
        setIsSpinning(true);
        void wheel.spin(idx, remaining, () => snd.tick()).then(() => {
          if (!live) return;
          setIsSpinning(false);
          setRevealedRoundId(spin.roundId);
        });
      } else {
        // Late join / recovery: land directly on the server's number; no replayed celebration
        // for a round that ended a while ago.
        if (remaining < -STALE_CELEBRATION_MS) celebratedRef.current = spin.roundId;
        wheel.setTo(idx);
        setRevealedRoundId(spin.roundId);
      }
    }, startIn);
    return () => {
      live = false;
      window.clearTimeout(timer);
      setIsSpinning(false);
    };
  }, [spinRoundId, controller]);

  const revealed = state.spin !== null && revealedRoundId === state.spin.roundId;
  const winningNumber = revealed ? state.spin!.winningNumber : null;
  const settledForRound = state.settled && state.spin && state.settled.roundId === state.spin.roundId ? state.settled : null;
  const myWin = settledForRound ? settledForRound.myWins.reduce((a, w) => a + w.winningPoints, 0) : 0;
  const [lastWin, setLastWin] = useState(0);

  // Celebration once the wheel has stopped AND the server settlement for that round arrived.
  useEffect(() => {
    if (!revealed || !settledForRound || celebratedRef.current === settledForRound.roundId) return;
    celebratedRef.current = settledForRound.roundId;
    const n = settledForRound.winningNumber;
    const staked = state.bets
      .filter((b) => b.roundId === settledForRound.roundId && b.status !== "CANCELLED")
      .reduce((a, b) => a + b.points, 0);
    setHit({ n, k: Date.now() });
    later(() => setHit(null), 3200);
    setLastWin(myWin);
    if (myWin > 0) {
      const big = myWin >= staked * 5 || myWin >= 10000;
      wheelRef.current?.setMode("win");
      later(() => wheelRef.current?.setMode("idle"), 2400);
      setBanner({ title: big ? "Big Win!" : "You Win!", sub: "+" + fmt(myWin), k: Date.now() });
      snd.win(big);
      const bal = balRef.current;
      if (bal && fxRef.current) {
        const t = stagePos(bal);
        fxRef.current.coins(630, 280, Math.min(70, 14 + Math.round(myWin / Math.max(1, staked)) * 3), t.x, t.y);
        if (big) fxRef.current.confetti(160);
      }
    } else if (staked > 0) {
      snd.lose();
      toast(`It's ${n}! Better luck next round`);
    } else {
      toast(`Winning number: ${n}`);
    }
  }, [revealed, settledForRound]);

  // ---- Current round's server-confirmed bids ----
  const roundId = state.round?.roundId ?? null;
  const roundBets = state.bets.filter((b) => b.roundId === roundId && b.status !== "CANCELLED");
  const totals: Record<number, number> = {};
  for (const b of roundBets) totals[b.number] = (totals[b.number] ?? 0) + b.points;
  const totalBet = roundBets.reduce((a, b) => a + b.points, 0);
  const totalsKey = JSON.stringify(totals);

  // Rebet source: the previous round's confirmed bids (memory only).
  const lastRoundBetsRef = useRef<Record<number, number> | null>(null);
  const roundBetsRef = useRef<{ roundId: string; totals: Record<number, number> } | null>(null);
  useEffect(() => {
    const cur = roundBetsRef.current;
    if (cur && cur.roundId !== roundId) {
      lastRoundBetsRef.current = cur.totals;
      roundBetsRef.current = null;
    }
    if (roundId) roundBetsRef.current = totalBet > 0 ? { roundId, totals: { ...totals } } : null;
  }, [roundId, totalsKey]);

  // ---- Keyboard amount entry: one input per number, submitted with Enter ----
  const minBet = state.config?.minBet ?? 1;
  const maxPer = state.config?.maxBetPerNumber ?? Number.MAX_SAFE_INTEGER;
  const maxRound = state.config?.maxBetPerRound ?? Number.MAX_SAFE_INTEGER;
  const [amounts, setAmounts] = useState<Record<number, string>>({});
  const [submitting, setSubmitting] = useState<Record<number, boolean>>({});
  const submittingRef = useRef(new Set<number>());
  // Bids whose ack timed out: the controller resolves them after reconnect. The input stays
  // locked until then and is cleared only if the server confirmed the amount.
  const [awaiting, setAwaiting] = useState<Record<number, { base: number; amount: number }>>({});
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => void (mountedRef.current = false);
  }, []);
  const setAmount = (n: number, v: string) => setAmounts((a) => ({ ...a, [n]: v }));
  useEffect(() => {
    if (state.pendingRequests > 0) return;
    const keys = Object.keys(awaiting).map(Number);
    if (!keys.length) return;
    for (const n of keys) if ((totals[n] ?? 0) >= awaiting[n].base + awaiting[n].amount) setAmount(n, "");
    setAwaiting({});
  }, [state.pendingRequests, totalsKey]);

  const r = state.round;
  const statusHint = (() => {
    if (state.connection !== "CONNECTED") return "Waiting for the game server";
    if (!state.player) return "Log in to bid";
    if (rulesNeedAcceptance) return "Read the rules to start bidding";
    if (!r) return "Waiting for the next round";
    if (r.phase === "OPEN") return remainingSeconds > 0 ? "" : "Bidding has closed";
    if (r.phase === "SETTLED") return "Next round starting soon";
    return "Bidding has closed for this round";
  })();

  const guard = () => {
    unlockAudio();
    if (canBid) return true;
    toast(statusHint || "Bidding has closed");
    shakeMedal();
    return false;
  };
  const enough = (pts: number) => state.balance === null || state.balance >= pts;
  const toBids = (t: Record<number, number>) => Object.entries(t).filter(([, p]) => p > 0).map(([n, p]) => ({ number: Number(n), points: p }));

  const submitAmount = async (n: number, el: HTMLElement) => {
    if (submittingRef.current.has(n) || awaiting[n]) return;
    if (!guard()) return;
    const raw = (amounts[n] ?? "").trim();
    if (!raw) return toast(`Enter an amount for ${n}`);
    const pts = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(pts) || pts < minBet) return toast(`Minimum bid is ${fmt(minBet)} points`);
    if ((totals[n] ?? 0) + pts > maxPer) return toast(`Max ${fmt(maxPer)} points per number`);
    if (totalBet + pts > maxRound) return toast(`Max ${fmt(maxRound)} points per round`);
    if (!enough(pts)) return toast("Not enough points");
    const base = totals[n] ?? 0;
    submittingRef.current.add(n);
    setSubmitting((m) => ({ ...m, [n]: true }));
    try {
      const ok = (await controller.placeBids([{ number: n, points: pts }])) > 0;
      if (!mountedRef.current) return;
      if (ok) {
        setAmount(n, "");
        snd.chip();
        const p = stagePos(el);
        fxRef.current?.burst(p.x, p.y, 6);
      } else if (controller.getState().pendingRequests > 0) {
        setAwaiting((w) => ({ ...w, [n]: { base, amount: pts } }));
        toast(`Bid on ${n} not confirmed yet — waiting for the server`);
      }
      // Rejected: the controller's notice is shown; the typed amount is kept for correction.
    } finally {
      submittingRef.current.delete(n);
      if (mountedRef.current) setSubmitting((m) => ({ ...m, [n]: false }));
    }
  };
  const onAmountKey = (n: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (!e.repeat) void submitAmount(n, e.currentTarget.closest(".spot") ?? e.currentTarget);
    } else if (e.key === "Escape") {
      setAmount(n, "");
    }
  };
  const undo = () => {
    if (!guard()) return;
    const last = roundBets.filter((b) => b.status === "ACTIVE").sort((a, b) => b.createdAt - a.createdAt)[0];
    if (!last) return toast("No bids to undo");
    snd.chip();
    void controller.cancel(last.betId);
  };
  const clear = () => {
    if (!guard()) return;
    if (!totalBet) return toast("No bids to clear");
    snd.chip();
    void controller.clear();
  };
  const rebet = () => {
    if (!guard()) return;
    const last = lastRoundBetsRef.current;
    if (!last) return toast("No previous bids yet");
    if (totalBet) return toast("Clear the board to rebet");
    const bids = toBids(last);
    if (!enough(bids.reduce((a, b) => a + b.points, 0))) return toast("Not enough points to rebet");
    snd.chip();
    void controller.placeBids(bids);
  };
  const double = () => {
    if (!guard()) return;
    if (!totalBet) return toast("Place a bid first");
    if (!enough(totalBet)) return toast("Not enough points to double");
    snd.chip();
    void controller.placeBids(toBids(totals));
  };

  // ---- Round status medallion (replaces the reference SPIN button) ----
  let medalMain = "WAIT";
  let medalSub = "NEXT ROUND";
  let medalCls = "idle";
  if (r) {
    switch (r.phase) {
      case "OPEN":
        if (remainingSeconds > 0) {
          medalMain = mmss(remainingSeconds);
          medalSub = canBid ? "BIDS OPEN" : "ROUND OPEN";
          medalCls = canBid && totalBet > 0 ? "ready" : canBid ? "" : "idle";
        } else {
          medalMain = "LOCK";
          medalSub = "BIDS CLOSED";
        }
        break;
      case "LOCKED":
      case "RESOLVING":
        medalMain = "LOCK";
        medalSub = "RESULT SOON";
        break;
      case "SPINNING":
        medalMain = "SPIN";
        medalSub = "GOOD LUCK";
        medalCls = "ready";
        break;
      case "SETTLED":
        medalMain = winningNumber !== null ? String(winningNumber) : "…";
        medalSub = "NEXT ROUND";
        break;
    }
  }

  // History: hold back the newest number until the wheel has revealed it.
  const shownHistoryRef = useRef(state.history);
  const hideLatest = state.spin !== null && !revealed && roundId === state.spin.roundId;
  if (!hideLatest) shownHistoryRef.current = state.history;
  const history = shownHistoryRef.current.slice(0, HISTORY_ROWS);

  // Timed recent rounds from the server (accounting timezone); falls back to bare numbers.
  const [recent, setRecent] = useState<{ tz: string; items: RoundHistoryItem[] } | null>(null);
  const historyKey = `${state.connection}|${state.history.join(",")}|${state.settled?.roundId ?? ""}`;
  useEffect(() => {
    if (state.connection !== "CONNECTED") return;
    let live = true;
    void controller.roundHistory({ range: "recent", limit: HISTORY_ROWS + 1 }).then((r) => {
      if (live && r.ok) setRecent({ tz: r.timeZone, items: r.items });
    });
    return () => {
      live = false;
    };
  }, [controller, historyKey]);
  const recentRows = recent
    ? recent.items.filter((it) => !(hideLatest && it.roundId === state.spin?.roundId)).slice(0, HISTORY_ROWS)
    : null;
  const todayDay = recent ? accountDayOf(controller.serverNow(), recent.tz) : "";
  const whenOf = (it: RoundHistoryItem) => (recent && it.accountDay === todayDay ? timeOf(it.settledAt, recent.tz) : shortDateTimeOf(it.settledAt, recent?.tz ?? "UTC"));

  const multiplier = state.config?.multiplier ?? 9;
  const strategyMode = state.rules?.engine === "TARGET_BALANCED_V1";
  const disconnected = state.connection !== "CONNECTED";
  const connLabel: Record<string, string> = { CONNECTED: "Connected", CONNECTING: "Connecting…", DISCONNECTED: "Disconnected", REPLACED: "Opened elsewhere" };
  const locked = !canBid ? " locked" : "";

  return (
    <div className="sl" ref={rootRef}>
      <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden="true">
        <defs>
          <linearGradient id="sl-pg" x1="0" x2="1"><stop offset="0" stopColor="#fff2a8" /><stop offset=".5" stopColor="#e0a21c" /><stop offset="1" stopColor="#8a5200" /></linearGradient>
          <linearGradient id="sl-pgv" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#fff6c0" /><stop offset=".55" stopColor="#e0a21c" /><stop offset="1" stopColor="#8a5200" /></linearGradient>
          <radialGradient id="sl-gem" cx=".35" cy=".3"><stop offset="0" stopColor="#ffd0d6" /><stop offset=".4" stopColor="#e01b38" /><stop offset="1" stopColor="#6a0010" /></radialGradient>
        </defs>
      </svg>

      <div className="sl-stage" ref={stageRef}>
        <div className="sl-curtain l" /><div className="sl-curtain r" />
        <div className="sl-beam b1" /><div className="sl-beam b2" /><div className="sl-beam b3" />
        <div className="sl-floor" /><div className="sl-valance" />

        <header className="sl-hdr">
          <div className="sl-pill" title="Virtual points">
            <span className="sl-coin" />
            <span className="sl-bal" ref={balRef}>—</span>
          </div>
          <div className="sl-pill lv">
            {state.player ? (
              <>
                <small>PLAYER</small>
                <span className="who">{state.player.displayName}</span>
                <button type="button" className="sl-link" onClick={() => void controller.logout()}>Log out</button>
              </>
            ) : (
              <span>Not logged in</span>
            )}
          </div>
          <div className="sl-grow" />
          <button type="button" className={`sl-rbtn${soundEnabled ? "" : " off"}`} aria-label={soundEnabled ? "Sound on" : "Sound off"} title={soundEnabled ? "Sound: on" : "Sound: off"} onClick={toggleSound}>
            <svg viewBox="0 0 24 24"><path d="M4 9h4l5-4v14l-5-4H4z" fill="#ffe27a" />{soundEnabled ? <path d="M16 8.5c1.6 1.8 1.6 5.2 0 7M18.5 6c3 3.3 3 8.7 0 12" stroke="#ffe27a" strokeWidth="2" fill="none" strokeLinecap="round" /> : <path d="M16 9l5 6M21 9l-5 6" stroke="#ff6a78" strokeWidth="2.2" strokeLinecap="round" />}</svg>
          </button>
          <button type="button" className="sl-rbtn" aria-label="Results and verification" title="Results and verification" onClick={() => setHistoryOpen(true)}>
            <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5" stroke="#ffe27a" strokeWidth="2.4" fill="none" /><path d="M12 7v5l3.5 2" stroke="#ffe27a" strokeWidth="2.4" fill="none" strokeLinecap="round" /></svg>
          </button>
          <button type="button" className="sl-rbtn" aria-label="Rules" title="Rules" onClick={() => setRulesOpen(true)}>
            <svg viewBox="0 0 24 24"><rect x="4" y="5" width="16" height="3" rx="1.5" fill="#ffe27a" /><rect x="4" y="10.5" width="16" height="3" rx="1.5" fill="#ffe27a" /><rect x="4" y="16" width="16" height="3" rx="1.5" fill="#ffe27a" /></svg>
          </button>
          <button type="button" className="sl-rbtn" aria-label="Settings" title="Settings" onClick={onSettings}>
            <svg viewBox="0 0 24 24"><path d="M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zm8 4.6v-2.2l-2.3-.5a6 6 0 0 0-.6-1.5l1.3-2-1.6-1.6-2 1.3a6 6 0 0 0-1.5-.6L12.9 3h-2.2l-.5 2.3a6 6 0 0 0-1.5.6l-2-1.3-1.6 1.6 1.3 2a6 6 0 0 0-.6 1.5L3.5 10.9v2.2l2.3.5c.1.5.3 1 .6 1.5l-1.3 2 1.6 1.6 2-1.3c.5.3 1 .5 1.5.6l.5 2.3h2.2l.5-2.3c.5-.1 1-.3 1.5-.6l2 1.3 1.6-1.6-1.3-2c.3-.5.5-1 .6-1.5z" fill="#ffe27a" /></svg>
          </button>
          <button type="button" className="sl-rbtn" aria-label="Back to Home" title="Back to Home" onClick={onBack}>
            <svg viewBox="0 0 24 24"><path d="M3 11.5 12 4l9 7.5" stroke="#ffe27a" strokeWidth="2.4" fill="none" strokeLinecap="round" strokeLinejoin="round" /><path d="M6 10.5V20h4.5v-5h3v5H18v-9.5" fill="#ffe27a" /></svg>
          </button>
        </header>

        <div className="sl-host"><img className="sl-hostimg" src={hostImg} alt="Show host" draggable={false} /></div>
        <div className="sl-wheelMain" ref={wheelBoxRef} />
        <img className="sl-stand" src={wheelStandImg} alt="" draggable={false} />

        <aside className={`sl-hist sl-mframe${locked}`} aria-label="Winning history">
          <h3 className="sl-gold">Winning History</h3>
          <ol className="sl-histList">
            {recentRows?.map((it) => {
              const isNew = revealed && !!settledForRound && it.roundId === settledForRound.roundId;
              const won = isNew && myWin > 0;
              return (
                <li key={it.roundId} className={isNew ? "new" : ""}>
                  <span className={`sl-hb2 ${colorOf(it.winningNumber)}`}>{it.winningNumber}</span>
                  <span className="lbl">
                    <b className={won ? "w" : ""}>{won ? `Won +${short(myWin)}` : `Number ${it.winningNumber}`}</b>
                    <time dateTime={new Date(it.settledAt).toISOString()}>{whenOf(it)} · #{it.roundNumber}</time>
                  </span>
                </li>
              );
            })}
            {!recentRows && history.map((n, i) => {
              const won = i === 0 && revealed && myWin > 0 && state.spin?.winningNumber === n;
              return (
                <li key={`${i}-${n}-${history.length}`} className={i === 0 && revealed && !!settledForRound ? "new" : ""}>
                  <span className={`sl-hb2 ${colorOf(n)}`}>{n}</span>
                  <span className="lbl">
                    <b className={won ? "w" : ""}>{won ? `Won +${short(myWin)}` : `Number ${n}`}</b>
                    {i === 0 ? "Latest result" : "Earlier result"}
                  </span>
                </li>
              );
            })}
          </ol>
          {(recentRows ? recentRows.length === 0 : history.length === 0) && <div className="sl-histEmpty">No results yet. Place a bid before the round closes!</div>}
          <button type="button" className="sbtn sl-viewHist" onClick={() => setHistoryOpen(true)}>VIEW HISTORY</button>
          <div className="sl-btns">
            <button type="button" className="sbtn" onClick={undo}>UNDO</button>
            <button type="button" className="sbtn" onClick={clear}>CLEAR</button>
            <button type="button" className="sbtn" onClick={rebet}>REBET</button>
            <button type="button" className="sbtn" onClick={double}>DOUBLE</button>
          </div>
        </aside>

        <section className={`sl-bar sl-mframe${locked}`} aria-label="Betting board">
          <div className="sl-slots">
            {BID_NUMBERS.map((n) => {
              const busy = !!submitting[n] || !!awaiting[n];
              return (
                <div
                  key={n}
                  className={`spot slot${hit && hit.n === n ? " hit" : ""}${busy ? " busy" : ""}`}
                  onMouseDown={(e) => {
                    if (!(e.target instanceof HTMLInputElement)) {
                      e.preventDefault();
                      e.currentTarget.querySelector("input")?.focus();
                    }
                  }}
                >
                  <div className="slot-head">
                    <span className="n">{n}</span>
                    <span className="o">{multiplier}×</span>
                  </div>
                  <div className="slot-body">
                    <span className={`slot-bid${totals[n] ? " on" : ""}`} title="Server-confirmed bid">
                      Bid <b>{totals[n] ? fmt(totals[n]) : "0"}</b>
                    </span>
                    <input
                      className={`slot-amt${(amounts[n] ?? "").length > 4 ? " long" : ""}`}
                      type="text"
                      inputMode="numeric"
                      autoComplete="off"
                      spellCheck={false}
                      maxLength={MAX_AMOUNT_DIGITS}
                      placeholder={awaiting[n] ? "Confirming…" : `Min ${minBet}`}
                      aria-label={`Bid amount for number ${n}. Press Enter to place.`}
                      value={amounts[n] ?? ""}
                      disabled={!canBid}
                      readOnly={busy}
                      onFocus={unlockAudio}
                      onChange={(e) => setAmount(n, e.target.value.replace(/\D+/g, "").slice(0, MAX_AMOUNT_DIGITS))}
                      onKeyDown={(e) => onAmountKey(n, e)}
                    />
                  </div>
                </div>
              );
            })}
            <div className={`sl-medal ${medalCls}`} ref={medalRef} role="status" aria-live="polite">
              <span>{medalMain}</span>
              <small>{isSpinning ? "SPINNING" : medalSub}</small>
            </div>
            <div className="sl-meta">
              <span>
                <span className={`sl-cdot ${state.connection.toLowerCase()}`} style={{ display: "inline-block", width: 9, height: 9, marginRight: 5 }} />
                {connLabel[state.connection] ?? state.connection}
                {r ? ` · #${r.roundNumber}` : ""}
              </span>
              <span>Total bet <b>{fmt(totalBet)}</b></span>
              <span>Last win <b>{fmt(lastWin)}</b></span>
              {state.pendingRequests > 0 && <small className="warn">{state.pendingRequests} unconfirmed</small>}
              <small>Virtual points · win = {multiplier}× bid</small>
              {strategyMode && <small>Result set by all bids, not random</small>}
            </div>
          </div>
        </section>

        {banner ? (
          <div key={banner.k} className="sl-banner show">
            <h3 className="sl-gold">{banner.title}</h3>
            <div>{banner.sub}</div>
          </div>
        ) : (
          <div className="sl-banner" />
        )}
        <div className={`sl-toast${toastOn ? " show" : ""}`} role="status">{toastMsg}</div>
        <canvas className="sl-fx" ref={fxCanvasRef} />
        <div className="sl-vig" />
        {historyOpen && (
          <HistoryPopup
            controller={controller}
            onClose={closeHistory}
            refreshKey={state.settled?.roundId ?? null}
            status={`${r ? `Round #${r.roundNumber} · ` : ""}${isSpinning ? "SPINNING" : `${medalMain} · ${medalSub}`}`}
          />
        )}
      </div>

      {disconnected && <ConnectionOverlay state={state} />}
      {!disconnected && !state.player && !rulesOpen && <PlayerLogin controller={controller} state={state} />}
      {rulesOpen && <RulesModal controller={controller} state={state} onClose={() => setRulesOpen(false)} mustAccept={rulesNeedAcceptance} />}
    </div>
  );
}

function ConnectionOverlay({ state }: { state: OnlineState }) {
  const text =
    state.connection === "REPLACED"
      ? "This terminal was opened in another window. Close this one."
      : state.connection === "CONNECTING"
        ? "Connecting to the game server…"
        : "Connection lost — reconnecting. Bidding is paused.";
  return (
    <div className="online-overlay" role="status">
      <NeonPanel className="online-card">
        <GlowText as="h2" color="blue">{state.connection === "REPLACED" ? "Session moved" : "Please wait"}</GlowText>
        <p>{text}</p>
      </NeonPanel>
    </div>
  );
}

function PlayerLogin({ controller, state }: { controller: OnlineSpinnerController; state: OnlineState }) {
  const [code, setCode] = useState("");
  const [pin, setPin] = useState("");
  const submit = async () => {
    if (await controller.login(code, pin)) setPin("");
  };
  return (
    <div className="online-overlay">
      <NeonPanel className="online-card">
        <GlowText as="h2" color="blue">Player login</GlowText>
        <label className="online-field">
          Player code
          <input className="input" value={code} onChange={(e) => setCode(e.target.value)} autoFocus />
        </label>
        <label className="online-field">
          PIN
          <input
            className="input"
            type="password"
            inputMode="numeric"
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 8))}
            onKeyDown={(e) => e.key === "Enter" && void submit()}
          />
        </label>
        {state.notice && <p className="online-error">{state.notice}</p>}
        <div className="online-actions">
          <NeonButton color="gold" disabled={state.busy || !code || pin.length < 4} onClick={() => void submit()}>
            {state.busy ? "Logging in…" : "Log in"}
          </NeonButton>
        </div>
        <p className="online-hint">Points are virtual and cannot be bought, sold or redeemed.</p>
      </NeonPanel>
    </div>
  );
}

function RulesModal({ controller, state, onClose, mustAccept }: { controller: OnlineSpinnerController; state: OnlineState; onClose: () => void; mustAccept: boolean }) {
  const c = state.config;
  return (
    <div className="online-overlay">
      <NeonPanel className="online-card online-card--wide">
        <GlowText as="h2" color="blue">{state.rules?.title ?? "Rules"}</GlowText>
        {state.rules?.engine === "TARGET_BALANCED_V1" && (
          <p className="online-disclosure online-disclosure--block">
            This is a strategy game. The winning number depends on the bids placed on all machines. It is not a random draw, and no payout percentage is guaranteed.
          </p>
        )}
        <div className="online-rules">{state.rules?.body ?? "Loading rules…"}</div>
        {c && (
          <dl className="online-kv online-kv--grid">
            <dt>Numbers</dt>
            <dd>{c.numbers.min}–{c.numbers.max}</dd>
            <dt>Winning bid credit</dt>
            <dd>{c.multiplier}× points</dd>
            <dt>Bidding time</dt>
            <dd>{Math.round(c.roundSeconds / 60)} min</dd>
            <dt>Bid limits</dt>
            <dd>min {c.minBet} · max {c.maxBetPerNumber} per number · {c.maxBetPerRound} per round</dd>
            <dt>Versions</dt>
            <dd>rules v{state.rules?.ruleVersion ?? c.ruleVersion} · settings v{c.configVersion}</dd>
          </dl>
        )}
        <p className="online-hint">Settings are set by the game server and cannot be changed on this terminal.</p>
        <div className="online-actions">
          {mustAccept ? (
            <NeonButton
              color="gold"
              disabled={!state.rules}
              onClick={() => {
                controller.acceptRules();
                onClose();
              }}
            >
              I have read the rules
            </NeonButton>
          ) : (
            <NeonButton color="blue" onClick={onClose}>Close</NeonButton>
          )}
        </div>
      </NeonPanel>
    </div>
  );
}

export default OnlineSpinner;
