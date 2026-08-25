import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import GlowText from "../../components/GlowText";
import NeonButton from "../../components/NeonButton";
import NeonPanel from "../../components/NeonPanel";
import SpinnerWheel from "./SpinnerWheel";
import PlayerEntriesPanel from "./PlayerEntriesPanel";
import TimerDisplay from "./TimerDisplay";
import WinningNumberPanel from "./WinningNumberPanel";
import HistoryPanel from "./HistoryPanel";
import spinnerBackground from "../../assets/GMbackground.png";
import { calculateSpinTargetRotation } from "./wheelGeometry";
import { generateWinningNumber } from "./random";
import { playSpinStartSound, playWinSound } from "./sound";
import { DEFAULT_ROUND_SECONDS, WIN_MULTIPLIER, MAX_HISTORY_ENTRIES, CELEBRATION_DURATION_MS } from "./types";
import type { SpinnerEntry, RoundStatus, WinnerResult, SpinnerRoundHistory } from "./types";
import { calculateWinners, calculateTotalPoints, createRoundHistory } from "../../game-engine/utils/gameUtils";
import {
  createEntry,
  removeEntry,
  clearEntries,
  getEntryCount,
  canMutateEntries,
} from "../../game-engine/services/roundService";
import { persistRoundHistory, loadRecentRoundHistory, clearPersistedRoundHistory } from "../../game-engine/services/persistenceService";
import { loadGameConfig, saveGameConfig } from "../../game-engine/config/gameConfig";

const SPINNER_CONFIG_PREFIX = "spinner";

// Each number 1-10 gets its own bid textbox, paired directly with it.
const BID_NUMBERS = Array.from({ length: 10 }, (_, i) => i + 1);

const MIN_SPIN_DURATION_MS = 6500;
const MAX_SPIN_DURATION_MS = 7500;
const BIG_WINNER_DURATION_MS = 2600;

// Fixed set of full-screen twinkle positions (percent of viewport) so the
// whole page feels alive with shimmer, not just the area around the wheel.
// Plain white (set in CSS) reads clearly against the golden background.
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

function Spinner() {
  const navigate = useNavigate();

  const [roundStatus, setRoundStatus] = useState<RoundStatus>("OPEN");
  const [entries, setEntries] = useState<SpinnerEntry[]>([]);

  const [playerName, setPlayerName] = useState("");
  const [bidAmounts, setBidAmounts] = useState<Partial<Record<number, string>>>({});
  const [bidError, setBidError] = useState<string | null>(null);

  const [rotation, setRotation] = useState(0);
  const [spinDurationMs, setSpinDurationMs] = useState(MIN_SPIN_DURATION_MS);
  const [isSpinning, setIsSpinning] = useState(false);
  const [winningNumber, setWinningNumber] = useState<number | null>(null);
  const [winners, setWinners] = useState<WinnerResult[]>([]);
  const [isCelebrating, setIsCelebrating] = useState(false);
  const [showBigWinner, setShowBigWinner] = useState(false);
  const [spinError, setSpinError] = useState<string | null>(null);
  const [remainingSeconds, setRemainingSeconds] = useState(DEFAULT_ROUND_SECONDS);

  const [soundEnabled, setSoundEnabled] = useState(true);
  const [winMultiplier, setWinMultiplier] = useState(WIN_MULTIPLIER);
  const [roundDurationSeconds, setRoundDurationSeconds] = useState(DEFAULT_ROUND_SECONDS);
  const [autoSpinEnabled, setAutoSpinEnabled] = useState(true);
  const [history, setHistory] = useState<SpinnerRoundHistory[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);

  const isSpinningRef = useRef(false);
  const pendingWinnerRef = useRef<number | null>(null);
  const fallbackTimeoutRef = useRef<number | null>(null);
  const celebrationTimeoutRef = useRef<number | null>(null);
  const bigWinnerTimeoutRef = useRef<number | null>(null);
  const entriesRef = useRef<SpinnerEntry[]>(entries);
  const soundEnabledRef = useRef(soundEnabled);
  const winMultiplierRef = useRef(winMultiplier);
  const roundDurationSecondsRef = useRef(roundDurationSeconds);
  const autoSpinEnabledRef = useRef(autoSpinEnabled);
  const roundEndsAtRef = useRef<number>(Date.now() + DEFAULT_ROUND_SECONDS * 1000);
  const startSpinRef = useRef<() => void>(() => {});

  useEffect(() => {
    entriesRef.current = entries;
  }, [entries]);

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  useEffect(() => {
    winMultiplierRef.current = winMultiplier;
  }, [winMultiplier]);

  useEffect(() => {
    roundDurationSecondsRef.current = roundDurationSeconds;
  }, [roundDurationSeconds]);

  useEffect(() => {
    autoSpinEnabledRef.current = autoSpinEnabled;
  }, [autoSpinEnabled]);

  // Load persisted history/config once on mount (no-ops outside Electron;
  // missing/invalid values fall back to the existing hardcoded defaults).
  useEffect(() => {
    let cancelled = false;

    loadRecentRoundHistory("SPINNER", MAX_HISTORY_ENTRIES).then((records) => {
      if (!cancelled && records.length > 0) {
        setHistory(records);
      }
    });

    loadGameConfig(SPINNER_CONFIG_PREFIX).then((config) => {
      if (cancelled) return;
      setSoundEnabled(config.soundEnabled);
      setWinMultiplier(config.winMultiplier);
      setAutoSpinEnabled(config.autoSpinEnabled);
      setRoundDurationSeconds(config.roundDurationSeconds);
      roundEndsAtRef.current = Date.now() + config.roundDurationSeconds * 1000;
      setRemainingSeconds(config.roundDurationSeconds);
    });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    return () => {
      if (fallbackTimeoutRef.current !== null) {
        window.clearTimeout(fallbackTimeoutRef.current);
      }
      if (celebrationTimeoutRef.current !== null) {
        window.clearTimeout(celebrationTimeoutRef.current);
      }
      if (bigWinnerTimeoutRef.current !== null) {
        window.clearTimeout(bigWinnerTimeoutRef.current);
      }
    };
  }, []);

  const canEdit = canMutateEntries(roundStatus);
  const canStartNewRound = roundStatus === "LOCKED" && !isSpinning;

  function clearCelebration() {
    setIsCelebrating(false);
    if (celebrationTimeoutRef.current !== null) {
      window.clearTimeout(celebrationTimeoutRef.current);
      celebrationTimeoutRef.current = null;
    }
  }

  function resetForm() {
    setPlayerName("");
    setBidAmounts({});
  }

  function toSpinnerEntry(result: Extract<ReturnType<typeof createEntry>, { ok: true }>): SpinnerEntry {
    return {
      id: result.entry.id,
      playerName: result.entry.playerName,
      number: result.entry.selection,
      points: result.entry.points,
      createdAt: result.entry.createdAt,
    };
  }

  function handleBidChange(number: number, value: string) {
    setBidAmounts((prev) => ({ ...prev, [number]: value }));
    setBidError(null);
  }

  /** Adds a single number's bid immediately (Enter inside its textbox). */
  function handleBidEnter(number: number) {
    if (!canEdit) return;

    const raw = bidAmounts[number] ?? "";
    if (raw.trim() === "") return;

    const parsedPoints = Number(raw);
    if (!Number.isFinite(parsedPoints) || parsedPoints < 1) {
      setBidError("Enter a valid bid amount.");
      return;
    }

    const result = createEntry({
      playerName,
      selection: number,
      points: parsedPoints,
      existingEntryCount: getEntryCount(entries),
    });

    if (!result.ok) return;

    setEntries((prev) => [...prev, toSpinnerEntry(result)]);
    setBidAmounts((prev) => {
      const next = { ...prev };
      delete next[number];
      return next;
    });
    setBidError(null);
  }

  /** Adds every number with a currently valid bid amount as its own entry
   * (main ADD ENTRY button) — invalid/empty boxes are silently skipped. */
  function handleAddAllBids() {
    if (!canEdit) return;

    const newEntries: SpinnerEntry[] = [];
    let runningCount = getEntryCount(entries);

    for (const number of BID_NUMBERS) {
      const raw = bidAmounts[number] ?? "";
      if (raw.trim() === "") continue;

      const parsedPoints = Number(raw);
      if (!Number.isFinite(parsedPoints) || parsedPoints < 1) continue;

      const result = createEntry({
        playerName,
        selection: number,
        points: parsedPoints,
        existingEntryCount: runningCount,
      });

      if (!result.ok) continue;

      newEntries.push(toSpinnerEntry(result));
      runningCount += 1;
    }

    if (newEntries.length === 0) {
      setBidError("Enter a bid amount for at least one number.");
      return;
    }

    setEntries((prev) => [...prev, ...newEntries]);
    resetForm();
    setBidError(null);
  }

  function handleRemoveEntry(id: string) {
    if (!canEdit) return;
    setEntries((prev) => removeEntry(prev, id, roundStatus));
  }

  function handleClearEntries() {
    if (!canEdit) return;
    setEntries((prev) => clearEntries(prev, roundStatus));
    resetForm();
  }

  function finishSpin() {
    if (!isSpinningRef.current) return;
    isSpinningRef.current = false;
    if (fallbackTimeoutRef.current !== null) {
      window.clearTimeout(fallbackTimeoutRef.current);
      fallbackTimeoutRef.current = null;
    }

    const winner = pendingWinnerRef.current;
    pendingWinnerRef.current = null;

    const roundEntries = entriesRef.current;
    const matchedWinners: WinnerResult[] = calculateWinners(
      roundEntries,
      (entry) => entry.number === winner,
      (entry) => entry.number,
      winMultiplierRef.current,
    );

    setIsSpinning(false);
    setWinningNumber(winner);
    setWinners(matchedWinners);

    if (soundEnabledRef.current) {
      playWinSound(matchedWinners.length > 0);
    }

    setIsCelebrating(true);
    if (celebrationTimeoutRef.current !== null) {
      window.clearTimeout(celebrationTimeoutRef.current);
    }
    celebrationTimeoutRef.current = window.setTimeout(() => {
      setIsCelebrating(false);
      celebrationTimeoutRef.current = null;
    }, CELEBRATION_DURATION_MS);

    // Big center-screen winning-number reveal: fades in, holds briefly,
    // fades out and hides — independent of (and in addition to) the result
    // panel's own always-visible winning-number display.
    setShowBigWinner(true);
    if (bigWinnerTimeoutRef.current !== null) {
      window.clearTimeout(bigWinnerTimeoutRef.current);
    }
    bigWinnerTimeoutRef.current = window.setTimeout(() => {
      setShowBigWinner(false);
      bigWinnerTimeoutRef.current = null;
    }, BIG_WINNER_DURATION_MS);

    const roundHistoryEntry: SpinnerRoundHistory = createRoundHistory({
      gameType: "SPINNER",
      winningSelection: winner as number,
      totalEntries: roundEntries.length,
      totalPoints: calculateTotalPoints(roundEntries),
      winners: matchedWinners,
    });
    setHistory((prev) => [roundHistoryEntry, ...prev].slice(0, MAX_HISTORY_ENTRIES));
    // Fire-and-forget: durability is a nice-to-have, must not delay the
    // celebration/UI flow above.
    void persistRoundHistory(roundHistoryEntry);
  }

  function startSpin() {
    if (isSpinningRef.current || roundStatus !== "OPEN") return;

    if (entriesRef.current.length === 0) {
      setSpinError("Add at least one entry before spinning.");
      return;
    }

    setSpinError(null);
    clearCelebration();
    setShowBigWinner(false);
    if (bigWinnerTimeoutRef.current !== null) {
      window.clearTimeout(bigWinnerTimeoutRef.current);
      bigWinnerTimeoutRef.current = null;
    }

    // Result is generated first; the animation only visualizes it afterwards.
    const winner = generateWinningNumber();
    const duration =
      MIN_SPIN_DURATION_MS + Math.floor(Math.random() * (MAX_SPIN_DURATION_MS - MIN_SPIN_DURATION_MS));
    const target = calculateSpinTargetRotation({ currentRotation: rotation, winningNumber: winner });

    pendingWinnerRef.current = winner;
    isSpinningRef.current = true;

    if (soundEnabledRef.current) {
      playSpinStartSound();
    }

    setWinningNumber(null);
    setWinners([]);
    setSpinDurationMs(duration);
    setRoundStatus("LOCKED");
    setIsSpinning(true);
    setRotation(target);

    if (fallbackTimeoutRef.current !== null) {
      window.clearTimeout(fallbackTimeoutRef.current);
    }
    fallbackTimeoutRef.current = window.setTimeout(finishSpin, duration + 400);
  }

  useEffect(() => {
    startSpinRef.current = startSpin;
  });

  // Deadline-based round countdown; only runs while the round is OPEN.
  useEffect(() => {
    if (roundStatus !== "OPEN") return;

    function tick() {
      const remaining = Math.max(0, Math.round((roundEndsAtRef.current - Date.now()) / 1000));
      setRemainingSeconds(remaining);

      if (remaining <= 0) {
        if (!autoSpinEnabledRef.current) {
          // Timer stays at 00:00; round remains OPEN and manual Spin Now
          // is still available (does not touch entries/round status).
          return;
        }
        if (entriesRef.current.length > 0) {
          startSpinRef.current();
        } else {
          roundEndsAtRef.current = Date.now() + roundDurationSecondsRef.current * 1000;
          setRemainingSeconds(roundDurationSecondsRef.current);
        }
      }
    }

    tick();
    const intervalId = window.setInterval(tick, 1000);
    return () => window.clearInterval(intervalId);
  }, [roundStatus]);

  function handleNewRound() {
    if (isSpinningRef.current) return;
    setEntries([]);
    resetForm();
    setWinningNumber(null);
    setWinners([]);
    setSpinError(null);
    clearCelebration();
    setShowBigWinner(false);
    if (bigWinnerTimeoutRef.current !== null) {
      window.clearTimeout(bigWinnerTimeoutRef.current);
      bigWinnerTimeoutRef.current = null;
    }
    roundEndsAtRef.current = Date.now() + roundDurationSecondsRef.current * 1000;
    setRemainingSeconds(roundDurationSecondsRef.current);
    setRoundStatus("OPEN");
    // Wheel keeps its current physical rotation; it is never reset to 0.
    // Recent round history is intentionally preserved here.
  }

  function handleClearHistory() {
    setHistory([]);
    void clearPersistedRoundHistory("SPINNER");
  }

  const hasWinner = winners.length > 0;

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
          <NeonButton
            color={soundEnabled ? "gold" : "purple"}
            className="home__action-btn"
            onClick={() =>
              setSoundEnabled((prev) => {
                const next = !prev;
                void saveGameConfig(SPINNER_CONFIG_PREFIX, {
                  roundDurationSeconds: roundDurationSecondsRef.current,
                  winMultiplier: winMultiplierRef.current,
                  soundEnabled: next,
                  autoSpinEnabled: autoSpinEnabledRef.current,
                });
                return next;
              })
            }
          >
            Sound: {soundEnabled ? "On" : "Off"}
          </NeonButton>
          <NeonButton color="purple" className="home__action-btn" onClick={() => setHistoryOpen(true)}>
            History
          </NeonButton>
          <NeonButton color="blue" className="home__action-btn" onClick={() => navigate("/home")}>
            Back to Home
          </NeonButton>
        </div>
      </header>

      <div className="spinner-page__body">
        <div className="spinner-corner spinner-corner--score">
          <PlayerEntriesPanel
            entries={entries}
            roundStatus={roundStatus}
            winners={winningNumber !== null ? winners : undefined}
            onRemove={handleRemoveEntry}
            onClear={handleClearEntries}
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
            onSpinEnd={finishSpin}
          />

          {spinError && <p className="spin-error">{spinError}</p>}
          <NeonButton
            color="orange"
            className="spin-now-btn"
            onClick={startSpin}
            disabled={isSpinning || roundStatus !== "OPEN"}
          >
            <span className="spin-now-btn__title">{isSpinning ? "SPINNING..." : "SPIN"}</span>
            {!isSpinning && <span className="spin-now-btn__subtitle">Click to Spin</span>}
          </NeonButton>
        </section>

        <div className="spinner-corner spinner-corner--winner">
          <WinningNumberPanel
            value={winningNumber}
            winners={winners}
            celebrating={isCelebrating}
            canStartNewRound={canStartNewRound}
            onNewRound={handleNewRound}
          />
        </div>

        <div className="spinner-corner spinner-corner--history">
          <NeonPanel className="spinner-recent-results">
            <span className="spinner-recent-results__label">Last Results</span>
            <div className="spinner-recent-results__chips">
              {history.length === 0 ? (
                <span className="spinner-recent-results__empty">No results yet.</span>
              ) : (
                history.slice(0, 8).map((round) => (
                  <span className="spinner-recent-results__chip" key={round.id}>
                    {round.winningSelection}
                  </span>
                ))
              )}
            </div>
          </NeonPanel>
        </div>

        <div className="spinner-bottom-controls">
          <NeonPanel className="entry-controls entry-controls--bid">
            <div className="bid-panel__top">
              <label className="bid-panel__name-label">
                Player
                <input
                  type="text"
                  className="input bid-panel__name-input"
                  placeholder="Optional"
                  value={playerName}
                  onChange={(e) => setPlayerName(e.target.value)}
                  disabled={!canEdit}
                />
              </label>
              {bidError && <p className="field-error bid-panel__error">{bidError}</p>}
              <NeonButton
                color="blue"
                className="entry-controls__add-btn bid-panel__add-btn"
                onClick={handleAddAllBids}
                disabled={!canEdit}
              >
                Add Entry
              </NeonButton>
            </div>

            <div className="bid-row">
              {BID_NUMBERS.map((number) => (
                <div className="bid-slot" key={number}>
                  <input
                    type="number"
                    min={1}
                    className="bid-slot__input"
                    value={bidAmounts[number] ?? ""}
                    onChange={(e) => handleBidChange(number, e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleBidEnter(number);
                      }
                    }}
                    disabled={!canEdit}
                  />
                  <span className="bid-slot__number">{number}</span>
                </div>
              ))}
            </div>
          </NeonPanel>
        </div>
      </div>

      {historyOpen && (
        <HistoryPanel history={history} onClose={() => setHistoryOpen(false)} onClear={handleClearHistory} />
      )}
    </div>
  );
}

export default Spinner;
