import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import GlowText from "../../components/GlowText";
import NeonButton from "../../components/NeonButton";
import NeonPanel from "../../components/NeonPanel";
import SpinnerWheel from "./SpinnerWheel";
import NumberSelector from "./NumberSelector";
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

const DEFAULT_POINTS = "10";
const MIN_SPIN_DURATION_MS = 6500;
const MAX_SPIN_DURATION_MS = 7500;

interface FormErrors {
  number?: string;
  points?: string;
}

function Spinner() {
  const navigate = useNavigate();

  const [roundStatus, setRoundStatus] = useState<RoundStatus>("OPEN");
  const [entries, setEntries] = useState<SpinnerEntry[]>([]);

  const [playerName, setPlayerName] = useState("");
  const [selectedNumber, setSelectedNumber] = useState<number | null>(null);
  const [pointsInput, setPointsInput] = useState(DEFAULT_POINTS);
  const [errors, setErrors] = useState<FormErrors>({});

  const [rotation, setRotation] = useState(0);
  const [spinDurationMs, setSpinDurationMs] = useState(MIN_SPIN_DURATION_MS);
  const [isSpinning, setIsSpinning] = useState(false);
  const [winningNumber, setWinningNumber] = useState<number | null>(null);
  const [winners, setWinners] = useState<WinnerResult[]>([]);
  const [isCelebrating, setIsCelebrating] = useState(false);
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
    setSelectedNumber(null);
    setPointsInput(DEFAULT_POINTS);
    setErrors({});
  }

  function handleSelectNumber(value: number) {
    setSelectedNumber(value);
    setErrors((prev) => ({ ...prev, number: undefined }));
  }

  function handlePointsChange(value: string) {
    setPointsInput(value);
    setErrors((prev) => ({ ...prev, points: undefined }));
  }

  function handleAddEntry() {
    if (!canEdit) return;

    const nextErrors: FormErrors = {};

    if (selectedNumber === null) {
      nextErrors.number = "Select a number.";
    }

    const parsedPoints = Number(pointsInput);
    if (pointsInput.trim() === "" || !Number.isFinite(parsedPoints) || parsedPoints < 1) {
      nextErrors.points = "Enter valid points.";
    }

    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);
      return;
    }

    const result = createEntry({
      playerName,
      selection: selectedNumber,
      points: parsedPoints,
      existingEntryCount: getEntryCount(entries),
    });

    if (!result.ok) return;

    const entry: SpinnerEntry = {
      id: result.entry.id,
      playerName: result.entry.playerName,
      number: result.entry.selection,
      points: result.entry.points,
      createdAt: result.entry.createdAt,
    };

    setEntries((prev) => [...prev, entry]);
    resetForm();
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
      {isCelebrating && hasWinner && <div className="spinner-flash" aria-hidden="true" />}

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

        <section className="spinner-right">
          <PlayerEntriesPanel
            entries={entries}
            roundStatus={roundStatus}
            winners={winningNumber !== null ? winners : undefined}
            onRemove={handleRemoveEntry}
            onClear={handleClearEntries}
          />

          <NeonPanel className="entry-controls">
            <div className="entry-controls__field">
              <label className="field-label">Player Name</label>
              <input
                type="text"
                className="input input--full"
                placeholder="Enter name (optional)"
                value={playerName}
                onChange={(e) => setPlayerName(e.target.value)}
                disabled={!canEdit}
              />
            </div>
            <div className="entry-controls__field">
              <label className="field-label">Select Number</label>
              <NumberSelector selected={selectedNumber} onSelect={handleSelectNumber} disabled={!canEdit} />
              {errors.number && <p className="field-error">{errors.number}</p>}
            </div>
            <div className="entry-controls__field">
              <label className="field-label">Points</label>
              <input
                type="number"
                className="input input--full"
                min={1}
                value={pointsInput}
                onChange={(e) => handlePointsChange(e.target.value)}
                disabled={!canEdit}
              />
              {errors.points && <p className="field-error">{errors.points}</p>}
            </div>
            <NeonButton
              color="blue"
              className="entry-controls__add-btn"
              onClick={handleAddEntry}
              disabled={!canEdit}
            >
              Add Entry
            </NeonButton>
          </NeonPanel>

          <div className="spinner-stats-row">
            <TimerDisplay remainingSeconds={remainingSeconds} />
            <WinningNumberPanel
              value={winningNumber}
              winners={winners}
              celebrating={isCelebrating}
              canStartNewRound={canStartNewRound}
              onNewRound={handleNewRound}
            />
          </div>
        </section>
      </div>

      {historyOpen && (
        <HistoryPanel history={history} onClose={() => setHistoryOpen(false)} onClear={handleClearHistory} />
      )}
    </div>
  );
}

export default Spinner;
