import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import GlowText from "../../../components/GlowText";
import NeonButton from "../../../components/NeonButton";
import NeonPanel from "../../../components/NeonPanel";
import SpinnerWheel from "../SpinnerWheel";
import PlayerEntriesPanel from "../PlayerEntriesPanel";
import TimerDisplay from "../TimerDisplay";
import WinningNumberPanel from "../WinningNumberPanel";
import spinnerBackground from "../../../assets/GMbackground.png";
import { calculateSpinTargetRotation } from "../wheelGeometry";
import { playSpinStartSound, playWinSound } from "../sound";
import { CELEBRATION_DURATION_MS } from "../types";
import type { SpinnerEntry, WinnerResult } from "../types";
import { loadSetting, saveSetting } from "../../../game-engine/services/persistenceService";
import { ONLINE_SETTING_KEYS } from "../../../online/config";
import { useControllerState, useOnlineSpinner } from "../../../online/useOnlineSpinner";
import type { OnlineSpinnerController, OnlineState } from "../../../online/controller";
import "../../../online/online.css";

// Online Spinner (Sprint 7): same layout, classes and sub-components as the offline
// Spinner, driven entirely by the server. No local results, timers or wallet.

const BID_NUMBERS = Array.from({ length: 10 }, (_, i) => i + 1);
const MIN_ANIMATION_MS = 1000;
const BIG_WINNER_DURATION_MS = 2600;

// Same decorative sparkle positions as the offline Spinner (copied; Spinner.tsx is not modified).
const SCREEN_SPARKLES = [
  { x: 6, y: 12, size: 16, delay: "0s", duration: "3.2s" },
  { x: 18, y: 78, size: 12, delay: "0.6s", duration: "3.8s" },
  { x: 32, y: 30, size: 10, delay: "1.4s", duration: "2.8s" },
  { x: 47, y: 8, size: 14, delay: "2.1s", duration: "3.5s" },
  { x: 62, y: 22, size: 11, delay: "0.3s", duration: "4s" },
  { x: 8, y: 55, size: 13, delay: "1.8s", duration: "3.1s" },
  { x: 90, y: 15, size: 18, delay: "0.9s", duration: "3.6s" },
  { x: 82, y: 45, size: 10, delay: "2.6s", duration: "2.9s" },
  { x: 95, y: 70, size: 15, delay: "1.2s", duration: "3.9s" },
  { x: 70, y: 88, size: 12, delay: "0.2s", duration: "3.3s" },
  { x: 40, y: 92, size: 17, delay: "1.6s", duration: "4.2s" },
  { x: 25, y: 6, size: 9, delay: "2.9s", duration: "2.7s" },
  { x: 55, y: 60, size: 10, delay: "3.3s", duration: "3.4s" },
  { x: 12, y: 35, size: 14, delay: "3.7s", duration: "3.7s" },
  { x: 78, y: 5, size: 11, delay: "1s", duration: "3s" },
  { x: 88, y: 92, size: 13, delay: "2.3s", duration: "3.6s" },
] as const;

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
  if (state.connection === "NEEDS_ACTIVATION" || state.connection === "TERMINAL_DISABLED" || state.connection === "INIT") {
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
            <dl className="online-kv">
              <dt>Machine ID</dt>
              <dd>{state.terminal?.machineIdDisplay}</dd>
              <dt>Game server</dt>
              <dd>{state.terminal?.backendUrl}</dd>
            </dl>
            <label className="online-field">
              Activation code
              <input className="input" value={code} placeholder="XXXX-XXXX-XXXX" onChange={(e) => setCode(e.target.value)} />
            </label>
            {state.notice && <p className="online-error">{state.notice}</p>}
            <div className="online-actions">
              <NeonButton color="gold" disabled={state.busy || code.trim().length < 4} onClick={() => void controller.activate(code)}>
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

function OnlineGame({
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

  const [soundEnabled, setSoundEnabled] = useState(true);
  const soundRef = useRef(true);
  useEffect(() => {
    void loadSetting(ONLINE_SETTING_KEYS.soundEnabled).then((v) => {
      if (v !== null) {
        setSoundEnabled(v === "true");
        soundRef.current = v === "true";
      }
    });
  }, []);
  const toggleSound = () => {
    const next = !soundEnabled;
    setSoundEnabled(next);
    soundRef.current = next;
    void saveSetting(ONLINE_SETTING_KEYS.soundEnabled, String(next));
  };

  const [bidAmounts, setBidAmounts] = useState<Partial<Record<number, string>>>({});
  const [bidError, setBidError] = useState<string | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);

  // ---- Wheel: animate only the server's number, timed by server start/duration ----
  const [rotation, setRotation] = useState(0);
  const [spinDurationMs, setSpinDurationMs] = useState(0);
  const [isSpinning, setIsSpinning] = useState(false);
  const [revealedRoundId, setRevealedRoundId] = useState<string | null>(null);
  const [isCelebrating, setIsCelebrating] = useState(false);
  const [showBigWinner, setShowBigWinner] = useState(false);
  const animatedRoundRef = useRef<string | null>(null);
  const rotationRef = useRef(0);

  const finishSpin = (roundId: string) => {
    setIsSpinning(false);
    setRevealedRoundId(roundId);
  };

  useEffect(() => {
    const spin = state.spin;
    if (!spin || animatedRoundRef.current === spin.roundId) return;
    animatedRoundRef.current = spin.roundId;
    const target = calculateSpinTargetRotation({ currentRotation: rotationRef.current, winningNumber: spin.winningNumber });
    rotationRef.current = target;
    const startIn = Math.max(0, spin.spinStartAt - controller.serverNow());
    const timer = window.setTimeout(() => {
      const remaining = spin.spinStartAt + spin.spinDurationMs - controller.serverNow();
      if (remaining >= MIN_ANIMATION_MS) {
        if (soundRef.current) playSpinStartSound();
        setSpinDurationMs(remaining);
        setIsSpinning(true);
        setRotation(target);
        // Fallback in case transitionend does not fire (e.g. window hidden).
        window.setTimeout(() => finishSpin(spin.roundId), remaining + 400);
      } else {
        // Late join / mid-spin recovery: land directly on the server's number.
        setSpinDurationMs(0);
        setRotation(target);
        finishSpin(spin.roundId);
      }
    }, startIn);
    return () => window.clearTimeout(timer);
  }, [state.spin, controller]);

  const revealed = state.spin !== null && revealedRoundId === state.spin.roundId;
  const winningNumber = revealed ? state.spin!.winningNumber : null;
  const settledForRound = state.settled && state.spin && state.settled.roundId === state.spin.roundId ? state.settled : null;

  const winners: WinnerResult[] = useMemo(
    () =>
      revealed && settledForRound
        ? settledForRound.myWins.map((w) => ({
            entryId: w.betId,
            playerName: state.player?.displayName ?? "",
            selection: w.number,
            points: w.points,
            winningPoints: w.winningPoints,
          }))
        : [],
    [revealed, settledForRound, state.player],
  );
  const hasWinner = winners.length > 0;

  // Celebration once the wheel has stopped AND the server settlement for that round arrived.
  const celebratedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!revealed || !settledForRound || celebratedRef.current === settledForRound.roundId) return;
    celebratedRef.current = settledForRound.roundId;
    if (soundRef.current) playWinSound(settledForRound.myWins.length > 0);
    setIsCelebrating(true);
    setShowBigWinner(true);
    const a = window.setTimeout(() => setIsCelebrating(false), CELEBRATION_DURATION_MS);
    const b = window.setTimeout(() => setShowBigWinner(false), BIG_WINNER_DURATION_MS);
    return () => {
      window.clearTimeout(a);
      window.clearTimeout(b);
    };
  }, [revealed, settledForRound]);

  // Rules must be read before participation (and again whenever the rule version changes).
  const rulesNeedAcceptance = state.rules !== null && state.rulesAcceptedVersion !== state.rules.ruleVersion;
  useEffect(() => {
    if (rulesNeedAcceptance) setRulesOpen(true);
  }, [rulesNeedAcceptance]);

  // ---- Entries (server-confirmed bids only) ----
  const entries: SpinnerEntry[] = state.bets
    .filter((b) => b.status !== "CANCELLED")
    .map((b) => ({ id: b.betId, playerName: state.player?.displayName ?? "", number: b.number, points: b.points, createdAt: b.createdAt }));
  const entriesStatus = canBid ? "OPEN" : "LOCKED";

  const collectBids = (only?: number) =>
    BID_NUMBERS.filter((n) => only === undefined || n === only)
      .map((n) => ({ number: n, raw: (bidAmounts[n] ?? "").trim() }))
      .filter((b) => b.raw !== "")
      .map((b) => ({ number: b.number, points: Number(b.raw) }));

  const submit = async (only?: number) => {
    if (!canBid) return;
    const bids = collectBids(only);
    if (bids.length === 0) return setBidError(only === undefined ? "Enter a bid amount for at least one number." : null);
    if (bids.some((b) => !Number.isInteger(b.points) || b.points < (state.config?.minBet ?? 1))) {
      return setBidError("Enter whole points of at least the minimum bid.");
    }
    setBidError(null);
    await controller.placeBids(bids);
    setBidAmounts((prev) => {
      const next = { ...prev };
      for (const b of bids) delete next[b.number];
      return next;
    });
  };

  const phaseLabel = (() => {
    const r = state.round;
    if (!r) return "Waiting for the next round…";
    switch (r.phase) {
      case "OPEN":
        return remainingSeconds > 0 ? "Bidding open" : "Bidding closed";
      case "LOCKED":
      case "RESOLVING":
        return "Bidding closed — result coming";
      case "SPINNING":
        return "Spinning…";
      case "SETTLED":
        return "Next round starting soon";
    }
  })();

  const strategyMode = state.rules?.engine === "TARGET_BALANCED_V1";
  const disconnected = state.connection !== "CONNECTED";

  return (
    <div className="spinner-page" style={{ backgroundImage: `url(${spinnerBackground})` }}>
      <div className="spinner-screen-sparkles" aria-hidden="true">
        {SCREEN_SPARKLES.map((s, i) => (
          <span
            key={i}
            className="spinner-screen-sparkle"
            style={{
              left: `${s.x}%`,
              top: `${s.y}%`,
              fontSize: s.size,
              animationDelay: s.delay,
              animationDuration: s.duration,
            }}
          >
            ✷
          </span>
        ))}
      </div>

      {isCelebrating && hasWinner && <div className="spinner-flash" aria-hidden="true" />}

      {showBigWinner && winningNumber !== null && (
        <div className="horse-race-big-winner" aria-hidden="true">
          <span className="horse-race-big-winner__label">Winning Number</span>
          <span className="horse-race-big-winner__number">{winningNumber}</span>
        </div>
      )}

      <header className="spinner-page__header">
        <GlowText as="h1" color="blue" className="spinner-page__title">
          Spin Wheel
        </GlowText>
        <div className="spinner-page__header-actions">
          <NeonButton color={soundEnabled ? "gold" : "purple"} className="home__action-btn" onClick={toggleSound}>
            Sound: {soundEnabled ? "On" : "Off"}
          </NeonButton>
          <NeonButton color="purple" className="home__action-btn" onClick={() => setRulesOpen(true)}>
            Rules
          </NeonButton>
          <NeonButton color="purple" className="home__action-btn" onClick={() => setHistoryOpen(true)}>
            History
          </NeonButton>
          <NeonButton color="blue" className="home__action-btn" onClick={onBack}>
            Back to Home
          </NeonButton>
        </div>
      </header>

      <OnlineStatusBar controller={controller} state={state} strategyMode={strategyMode} onSettings={onSettings} />

      <div className="spinner-page__body">
        <div className="spinner-corner spinner-corner--score">
          <PlayerEntriesPanel
            entries={entries}
            roundStatus={entriesStatus}
            winners={revealed ? winners : undefined}
            onRemove={(id) => void controller.cancel(id)}
            onClear={() => void controller.clear()}
          />
        </div>

        <div className="spinner-corner spinner-corner--timer">
          <TimerDisplay remainingSeconds={remainingSeconds} />
        </div>

        <section className="spinner-left">
          <div className="spinner-decor" aria-hidden="true">
            <svg className="spinner-decor-line spinner-decor-line--left" viewBox="0 0 120 200" fill="none">
              <path d="M60 0 L40 60 L70 70 L20 200" stroke="var(--neon-purple)" strokeWidth="2" />
            </svg>
            <svg className="spinner-decor-line spinner-decor-line--right" viewBox="0 0 120 200" fill="none">
              <path d="M60 0 L80 60 L50 70 L100 200" stroke="var(--neon-pink)" strokeWidth="2" />
            </svg>
            <span className="spinner-spark spinner-spark--1" />
            <span className="spinner-spark spinner-spark--2" />
            <span className="spinner-spark spinner-spark--3" />
            <span className="spinner-spark spinner-spark--4" />
            <span className="spinner-spark spinner-spark--5" />
          </div>

          <SpinnerWheel
            rotation={rotation}
            spinning={isSpinning}
            spinDurationMs={spinDurationMs}
            winningNumber={winningNumber}
            celebrating={isCelebrating}
            hasWinner={hasWinner}
            onSpinEnd={() => state.spin && finishSpin(state.spin.roundId)}
          />
          <div className="online-phase">{phaseLabel}</div>
        </section>

        <div className="spinner-corner spinner-corner--winner">
          <WinningNumberPanel value={winningNumber} winners={winners} celebrating={isCelebrating} canStartNewRound={false} onNewRound={() => undefined} />
        </div>

        <div className="spinner-corner spinner-corner--history">
          <NeonPanel className="spinner-recent-results">
            <span className="spinner-recent-results__label">Last Results</span>
            <div className="spinner-recent-results__chips">
              {state.history.length === 0 ? (
                <span className="spinner-recent-results__empty">No results yet.</span>
              ) : (
                state.history.slice(0, 8).map((n, i) => (
                  <span className="spinner-recent-results__chip" key={`${i}-${n}`}>
                    {n}
                  </span>
                ))
              )}
            </div>
          </NeonPanel>
        </div>

        <div className="spinner-bottom-controls">
          <NeonPanel className="entry-controls entry-controls--bid">
            <div className="bid-panel__top">
              <div className="bid-panel__name-label">
                Player <strong className="online-player-name">{state.player?.displayName ?? "—"}</strong>
              </div>
              {(bidError || state.notice) && <p className="field-error bid-panel__error">{bidError ?? state.notice}</p>}
              <NeonButton color="blue" className="entry-controls__add-btn bid-panel__add-btn" onClick={() => void submit()} disabled={!canBid}>
                Place Bids
              </NeonButton>
            </div>

            <div className="bid-row">
              {BID_NUMBERS.map((number) => (
                <div className="bid-slot" key={number}>
                  <input
                    type="number"
                    min={state.config?.minBet ?? 1}
                    className="bid-slot__input"
                    value={bidAmounts[number] ?? ""}
                    onChange={(e) => {
                      setBidAmounts((prev) => ({ ...prev, [number]: e.target.value }));
                      setBidError(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void submit(number);
                      }
                    }}
                    disabled={!canBid}
                  />
                  <span className="bid-slot__number">{number}</span>
                </div>
              ))}
            </div>
          </NeonPanel>
        </div>
      </div>

      {disconnected && <ConnectionOverlay state={state} />}
      {!disconnected && !state.player && !rulesOpen && <PlayerLogin controller={controller} state={state} />}
      {rulesOpen && <RulesModal controller={controller} state={state} onClose={() => setRulesOpen(false)} mustAccept={rulesNeedAcceptance} />}
      {historyOpen && <HistoryModal controller={controller} state={state} onClose={() => setHistoryOpen(false)} />}
    </div>
  );
}

// ---------------------------------------------------------------------------

function OnlineStatusBar({ controller, state, strategyMode, onSettings }: { controller: OnlineSpinnerController; state: OnlineState; strategyMode: boolean; onSettings: () => void }) {
  const label: Record<string, string> = { CONNECTED: "Connected", CONNECTING: "Connecting…", DISCONNECTED: "Disconnected", REPLACED: "Opened elsewhere" };
  return (
    <div className="online-statusbar">
      <span className={`online-dot online-dot--${state.connection.toLowerCase()}`} />
      <span>{label[state.connection] ?? state.connection}</span>
      <span className="online-sep">·</span>
      <span>{state.machineName ?? "Terminal"}</span>
      {state.round && (
        <>
          <span className="online-sep">·</span>
          <span>Round #{state.round.roundNumber}</span>
        </>
      )}
      {state.rules && (
        <>
          <span className="online-sep">·</span>
          <span>Rules v{state.rules.ruleVersion}</span>
        </>
      )}
      {strategyMode && <span className="online-disclosure">Strategy game: results depend on all players' bids — not random</span>}
      <span className="online-spacer" />
      {state.player ? (
        <>
          <span>
            {state.player.displayName} · <strong>{state.balance ?? "—"}</strong> points
          </span>
          <button type="button" className="online-link" onClick={() => void controller.logout()}>
            Log out
          </button>
        </>
      ) : (
        <span>Not logged in</span>
      )}
      {state.pendingRequests > 0 && <span className="online-pending">{state.pendingRequests} unconfirmed</span>}
      <button type="button" className="online-link" onClick={onSettings}>
        Settings
      </button>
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

function HistoryModal({ controller, state, onClose }: { controller: OnlineSpinnerController; state: OnlineState; onClose: () => void }) {
  const [verification, setVerification] = useState<string | null>(null);
  const lastSettledRoundId = state.round?.phase === "SETTLED" ? state.round.roundId : state.settled?.roundId ?? null;
  const verify = async () => {
    if (!lastSettledRoundId) return;
    const r = await controller.verify(lastSettledRoundId);
    if (!r.ok) return setVerification("Verification is available once the round has settled.");
    const v = r.verification;
    setVerification(
      `Round #${r.roundNumber} · number ${r.winningNumber} · ${r.engine}\n` +
        `Commitment matches revealed seed: ${v.commitmentOk ? "yes" : "no"}\n` +
        `Result recomputed independently: ${v.numberOk ? "yes" : "no"} (${v.recomputedNumber})\n` +
        (r.tieSet ? `Equal-score numbers drawn from: ${r.tieSet.join(", ")}\n` : "") +
        `Seed: ${r.seed}`,
    );
  };
  return (
    <div className="online-overlay">
      <NeonPanel className="online-card online-card--wide">
        <GlowText as="h2" color="blue">Recent results</GlowText>
        <div className="spinner-recent-results__chips">
          {state.history.length === 0 ? <span>No results yet.</span> : state.history.map((n, i) => <span className="spinner-recent-results__chip" key={`${i}-${n}`}>{n}</span>)}
        </div>
        <div className="online-actions">
          <NeonButton color="purple" disabled={!lastSettledRoundId} onClick={() => void verify()}>
            Verify last round
          </NeonButton>
          <NeonButton color="blue" onClick={onClose}>Close</NeonButton>
        </div>
        {verification && <pre className="online-rules">{verification}</pre>}
      </NeonPanel>
    </div>
  );
}

export default OnlineSpinner;
