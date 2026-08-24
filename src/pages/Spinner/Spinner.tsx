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

const DEFAULT_POINTS = "10";
const MIN_SPIN_DURATION_MS = 6500;
const MAX_SPIN_DURATION_MS = 7500;

interface FormErrors {
  number?: string;
  points?: string;
}

function createId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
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
  const [history, setHistory] = useState<SpinnerRoundHistory[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);

  const isSpinningRef = useRef(false);
  const pendingWinnerRef = useRef<number | null>(null);
  const fallbackTimeoutRef = useRef<number | null>(null);
  const celebrationTimeoutRef = useRef<number | null>(null);
  const entriesRef = useRef<SpinnerEntry[]>(entries);
  const soundEnabledRef = useRef(soundEnabled);
  const roundEndsAtRef = useRef<number>(Date.now() + DEFAULT_ROUND_SECONDS * 1000);
  const startSpinRef = useRef<() => void>(() => {});

  useEffect(() => {
    entriesRef.current = entries;
  }, [entries]);

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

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

  const canEdit = roundStatus === "OPEN";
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

    const entry: SpinnerEntry = {
      id: createId(),
      playerName: playerName.trim() || `Player ${entries.length + 1}`,
      number: selectedNumber as number,
      points: Math.floor(parsedPoints),
      createdAt: Date.now(),
    };

    setEntries((prev) => [...prev, entry]);
    resetForm();
  }

  function handleRemoveEntry(id: string) {
    if (!canEdit) return;
    setEntries((prev) => prev.filter((entry) => entry.id !== id));
  }

  function handleClearEntries() {
    if (!canEdit) return;
    setEntries([]);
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
    const matchedWinners: WinnerResult[] = roundEntries
      .filter((entry) => entry.number === winner)
      .map((entry) => ({
        entryId: entry.id,
        playerName: entry.playerName,
        points: entry.points,
        winningPoints: entry.points * WIN_MULTIPLIER,
      }));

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

    const totalWinningPoints = matchedWinners.reduce((sum, w) => sum + w.winningPoints, 0);
    setHistory((prev) =>
      [
        {
          id: createId(),
          completedAt: Date.now(),
          winningNumber: winner as number,
          totalEntries: roundEntries.length,
          totalPoints: roundEntries.reduce((sum, e) => sum + e.points, 0),
          winnerCount: matchedWinners.length,
          totalWinningPoints,
        },
        ...prev,
      ].slice(0, MAX_HISTORY_ENTRIES),
    );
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
        if (entriesRef.current.length > 0) {
          startSpinRef.current();
        } else {
          roundEndsAtRef.current = Date.now() + DEFAULT_ROUND_SECONDS * 1000;
          setRemainingSeconds(DEFAULT_ROUND_SECONDS);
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
    roundEndsAtRef.current = Date.now() + DEFAULT_ROUND_SECONDS * 1000;
    setRemainingSeconds(DEFAULT_ROUND_SECONDS);
    setRoundStatus("OPEN");
    // Wheel keeps its current physical rotation; it is never reset to 0.
    // Recent round history is intentionally preserved here.
  }

  function handleClearHistory() {
    setHistory([]);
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
            onClick={() => setSoundEnabled((prev) => !prev)}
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

          {spinError && <p className="spin-error">{spinError}</p>}
          <NeonButton
            color="orange"
            className="spin-now-btn"
            onClick={startSpin}
            disabled={isSpinning || roundStatus !== "OPEN"}
          >
            {isSpinning ? "Spinning..." : "Spin Now"}
          </NeonButton>
        </section>
      </div>

      {historyOpen && (
        <HistoryPanel history={history} onClose={() => setHistoryOpen(false)} onClear={handleClearHistory} />
      )}
    </div>
  );
}

export default Spinner;
