import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import GlowText from "../../components/GlowText";
import NeonButton from "../../components/NeonButton";
import NeonPanel from "../../components/NeonPanel";
import RaceTrack from "./RaceTrack";
import HorseSelector from "./HorseSelector";
import PlayerEntriesPanel from "./PlayerEntriesPanel";
import TimerDisplay from "./TimerDisplay";
import WinningHorsePanel from "./WinningHorsePanel";
import HorseHistoryPanel from "./HorseHistoryPanel";
import type { HorseRaceEntry } from "./types";
import { HORSE_COUNT } from "./types";
import { generateWinningHorse } from "./random";
import { generateRacePlan } from "./racePlan";
import type { RacePlan } from "./racePlan";
import { playRaceStartSound, playRaceFinishSound, playWinnerCheerSound } from "./sound";
import type { RoundStatus, GameWinner, GameRoundHistory } from "../../game-engine/types/gameTypes";
import {
  createEntry,
  removeEntry,
  clearEntries,
  getEntryCount,
  canMutateEntries,
} from "../../game-engine/services/roundService";
import { calculateWinners, calculateTotalPoints, createRoundHistory } from "../../game-engine/utils/gameUtils";
import {
  persistRoundHistory,
  loadRecentRoundHistory,
  clearPersistedRoundHistory,
} from "../../game-engine/services/persistenceService";
import { loadGameConfig, DEFAULT_GAME_CONFIG } from "../../game-engine/config/gameConfig";
import type { GameConfig } from "../../game-engine/config/gameConfig";
import { useCountdown } from "../../game-engine/hooks/useCountdown";
import { MAX_HISTORY_ITEMS } from "../../game-engine/constants/gameDefaults";

const HORSE_RACING_CONFIG_PREFIX = "horseRacing";
const DEFAULT_POINTS = "10";
const START_POSITIONS = Array(HORSE_COUNT).fill(0);
const CELEBRATION_DURATION_MS = 3000;
const BIG_WINNER_DURATION_MS = 2600;

interface FormErrors {
  horse?: string;
  points?: string;
}

function HorseRace() {
  const navigate = useNavigate();

  const [roundStatus, setRoundStatus] = useState<RoundStatus>("OPEN");
  const [entries, setEntries] = useState<HorseRaceEntry[]>([]);

  const [playerName, setPlayerName] = useState("");
  const [selectedHorse, setSelectedHorse] = useState<number | null>(null);
  const [pointsInput, setPointsInput] = useState(DEFAULT_POINTS);
  const [errors, setErrors] = useState<FormErrors>({});
  const [startError, setStartError] = useState<string | null>(null);

  const [config, setConfig] = useState<GameConfig>(DEFAULT_GAME_CONFIG);

  const [positions, setPositions] = useState<number[]>(START_POSITIONS);
  const [transitionMs, setTransitionMs] = useState(0);
  const [isRacing, setIsRacing] = useState(false);
  const [winningHorse, setWinningHorse] = useState<number | null>(null);
  const [winners, setWinners] = useState<GameWinner[]>([]);
  const [isCelebrating, setIsCelebrating] = useState(false);
  const [showBigWinner, setShowBigWinner] = useState(false);

  const [history, setHistory] = useState<GameRoundHistory[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);

  const isRacingRef = useRef(false);
  const raceTimeoutsRef = useRef<number[]>([]);
  const celebrationTimeoutRef = useRef<number | null>(null);
  const bigWinnerTimeoutRef = useRef<number | null>(null);
  const configRef = useRef(config);
  const entriesRef = useRef(entries);
  const startRaceRef = useRef<() => void>(() => {});

  const canEdit = canMutateEntries(roundStatus);
  const canStartNewRace = roundStatus === "COMPLETED" && !isRacing;

  useEffect(() => {
    configRef.current = config;
  }, [config]);

  useEffect(() => {
    entriesRef.current = entries;
  }, [entries]);

  // Reuses the Sprint 3.1 shared countdown hook. Timer expiry auto-starts
  // the race only when configured to, and always through the same
  // `startRace()` used by the manual button (via a ref so this callback
  // never captures a stale `startRace` closure).
  const { remainingSeconds, start } = useCountdown({
    duration: DEFAULT_GAME_CONFIG.roundDurationSeconds,
    active: roundStatus === "OPEN",
    onExpire: () => {
      if (configRef.current.autoSpinEnabled && entriesRef.current.length > 0) {
        startRaceRef.current();
      }
    },
  });

  useEffect(() => {
    let cancelled = false;
    loadGameConfig(HORSE_RACING_CONFIG_PREFIX).then((loaded) => {
      if (cancelled) return;
      setConfig(loaded);
      start(loaded.roundDurationSeconds);
    });

    loadRecentRoundHistory("HORSE_RACING", MAX_HISTORY_ITEMS).then((records) => {
      if (!cancelled && records.length > 0) {
        setHistory(records);
      }
    });

    return () => {
      cancelled = true;
    };
    // Intentionally run once on mount only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Clears any pending race-segment/celebration timers so nothing fires
  // (or plays a sound) after the page has been left.
  useEffect(() => {
    return () => {
      raceTimeoutsRef.current.forEach((id) => window.clearTimeout(id));
      if (celebrationTimeoutRef.current !== null) {
        window.clearTimeout(celebrationTimeoutRef.current);
      }
      if (bigWinnerTimeoutRef.current !== null) {
        window.clearTimeout(bigWinnerTimeoutRef.current);
      }
    };
  }, []);

  function resetForm() {
    setPlayerName("");
    setSelectedHorse(null);
    setPointsInput(DEFAULT_POINTS);
    setErrors({});
  }

  function handleSelectHorse(value: number) {
    setSelectedHorse(value);
    setErrors((prev) => ({ ...prev, horse: undefined }));
  }

  function handlePointsChange(value: string) {
    setPointsInput(value);
    setErrors((prev) => ({ ...prev, points: undefined }));
  }

  function handleAddEntry() {
    if (!canEdit) return;

    const nextErrors: FormErrors = {};
    if (selectedHorse === null) {
      nextErrors.horse = "Select a horse.";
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
      selection: selectedHorse,
      points: parsedPoints,
      existingEntryCount: getEntryCount(entries),
    });

    if (!result.ok) return;

    const entry: HorseRaceEntry = {
      id: result.entry.id,
      playerName: result.entry.playerName,
      horse: result.entry.selection,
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

  function runSegment(plan: RacePlan, index: number) {
    if (index >= plan.segments.length) {
      finishRace(plan);
      return;
    }

    const segment = plan.segments[index];
    setTransitionMs(segment.durationMs);
    setPositions(segment.positions);

    const timeoutId = window.setTimeout(() => runSegment(plan, index + 1), segment.durationMs);
    raceTimeoutsRef.current.push(timeoutId);
  }

  function finishRace(plan: RacePlan) {
    isRacingRef.current = false;
    setIsRacing(false);
    setRoundStatus("COMPLETED");

    const roundEntries = entriesRef.current;
    const matchedWinners = calculateWinners(
      roundEntries,
      (entry) => entry.horse === plan.winningHorse,
      (entry) => entry.horse,
      configRef.current.winMultiplier,
    );

    setWinningHorse(plan.winningHorse);
    setWinners(matchedWinners);

    if (configRef.current.soundEnabled) {
      playRaceFinishSound(matchedWinners.length > 0);
      if (matchedWinners.length > 0) {
        playWinnerCheerSound();
      }
    }

    // Winning horse always gets a highlight; the full flash/sparkle burst
    // is reserved for when a player actually won (smaller celebration
    // otherwise), settling back to normal after a few seconds.
    setIsCelebrating(true);
    if (celebrationTimeoutRef.current !== null) {
      window.clearTimeout(celebrationTimeoutRef.current);
    }
    celebrationTimeoutRef.current = window.setTimeout(() => {
      setIsCelebrating(false);
      celebrationTimeoutRef.current = null;
      // Horses glide back to the starting line once the celebration settles,
      // without waiting for "New Race" (round stays COMPLETED either way).
      setTransitionMs(900);
      setPositions(START_POSITIONS);
    }, CELEBRATION_DURATION_MS);

    // Big center-screen winning number: fades in, holds briefly, fades out
    // and hides — independent of (and in addition to) the result panel's
    // own always-visible winning-number display.
    setShowBigWinner(true);
    if (bigWinnerTimeoutRef.current !== null) {
      window.clearTimeout(bigWinnerTimeoutRef.current);
    }
    bigWinnerTimeoutRef.current = window.setTimeout(() => {
      setShowBigWinner(false);
      bigWinnerTimeoutRef.current = null;
    }, BIG_WINNER_DURATION_MS);

    const roundHistoryEntry = createRoundHistory({
      gameType: "HORSE_RACING",
      winningSelection: plan.winningHorse,
      totalEntries: roundEntries.length,
      totalPoints: calculateTotalPoints(roundEntries),
      winners: matchedWinners,
    });
    setHistory((prev) => [roundHistoryEntry, ...prev].slice(0, MAX_HISTORY_ITEMS));
    // Fire-and-forget: durability is a nice-to-have, must not delay the UI.
    void persistRoundHistory(roundHistoryEntry);
  }

  function startRace() {
    if (isRacingRef.current || roundStatus !== "OPEN") return;

    if (entriesRef.current.length === 0) {
      setStartError("Add at least one entry before starting the race.");
      return;
    }

    setStartError(null);
    isRacingRef.current = true;
    setIsRacing(true);
    setWinningHorse(null);
    setWinners([]);
    setIsCelebrating(false);
    setShowBigWinner(false);
    setPositions(START_POSITIONS);
    setTransitionMs(0);
    setRoundStatus("LOCKED");

    if (configRef.current.soundEnabled) {
      playRaceStartSound();
    }

    raceTimeoutsRef.current.forEach((id) => window.clearTimeout(id));
    raceTimeoutsRef.current = [];
    if (celebrationTimeoutRef.current !== null) {
      window.clearTimeout(celebrationTimeoutRef.current);
      celebrationTimeoutRef.current = null;
    }
    if (bigWinnerTimeoutRef.current !== null) {
      window.clearTimeout(bigWinnerTimeoutRef.current);
      bigWinnerTimeoutRef.current = null;
    }

    // The winner and the full animation plan are generated up front — the
    // animation only visualizes an already-decided result, never the other
    // way around.
    const winner = generateWinningHorse();
    const plan = generateRacePlan(winner);

    setRoundStatus("PLAYING");
    runSegment(plan, 0);
  }

  useEffect(() => {
    startRaceRef.current = startRace;
  });

  function handleNewRace() {
    if (isRacingRef.current) return;
    setEntries([]);
    resetForm();
    setWinningHorse(null);
    setWinners([]);
    setStartError(null);
    setIsCelebrating(false);
    setShowBigWinner(false);
    if (celebrationTimeoutRef.current !== null) {
      window.clearTimeout(celebrationTimeoutRef.current);
      celebrationTimeoutRef.current = null;
    }
    if (bigWinnerTimeoutRef.current !== null) {
      window.clearTimeout(bigWinnerTimeoutRef.current);
      bigWinnerTimeoutRef.current = null;
    }
    setPositions(START_POSITIONS);
    setTransitionMs(0);
    setRoundStatus("OPEN");
    start(configRef.current.roundDurationSeconds);
    // Recent race history is intentionally preserved here.
  }

  function handleClearHistory() {
    setHistory([]);
    void clearPersistedRoundHistory("HORSE_RACING");
  }

  const hasWinner = winners.length > 0;

  return (
    <div className="horse-race-page">
      {isCelebrating && hasWinner && <div className="horse-race-flash" aria-hidden="true" />}

      {showBigWinner && winningHorse !== null && (
        <div className="horse-race-big-winner" aria-hidden="true">
          <span className="horse-race-big-winner__label">Winning Horse</span>
          <span className="horse-race-big-winner__number">{winningHorse}</span>
        </div>
      )}

      <header className="horse-race-page__header">
        <div>
          <GlowText as="h1" color="purple" className="horse-race-page__title">
            Horse Racing
          </GlowText>
          <p className="app-subtitle">Choose Your Horse</p>
        </div>
        <div className="horse-race-page__header-actions">
          <NeonButton color="purple" className="home__action-btn" onClick={() => setHistoryOpen(true)}>
            History
          </NeonButton>
          <NeonButton color="purple" className="home__action-btn" onClick={() => navigate("/home")}>
            Back to Home
          </NeonButton>
        </div>
      </header>

      <div className={"horse-race-page__body" + (isRacing ? " horse-race-page__body--racing" : "")}>
        <section className="horse-race-left">
          <RaceTrack
            positions={positions}
            transitionMs={transitionMs}
            winningHorse={winningHorse}
            celebrating={isCelebrating}
            fullscreen={isRacing}
          />
        </section>

        {!isRacing && (
          <section className="horse-race-right">
            <PlayerEntriesPanel
              entries={entries}
              roundStatus={roundStatus}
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
                <label className="field-label">Select Horse</label>
                <HorseSelector selected={selectedHorse} onSelect={handleSelectHorse} disabled={!canEdit} />
                {errors.horse && <p className="field-error">{errors.horse}</p>}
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
              <WinningHorsePanel
                value={winningHorse}
                winners={winners}
                winMultiplier={config.winMultiplier}
                celebrating={isCelebrating}
                canStartNewRace={canStartNewRace}
                onNewRace={handleNewRace}
              />
            </div>

            {startError && <p className="spin-error">{startError}</p>}
            <NeonButton
              color="orange"
              className="spin-now-btn"
              onClick={startRace}
              disabled={roundStatus !== "OPEN"}
            >
              <span className="spin-now-btn__title">{isRacing ? "RACING..." : "Start Race"}</span>
            </NeonButton>
          </section>
        )}
      </div>

      {historyOpen && (
        <HorseHistoryPanel history={history} onClose={() => setHistoryOpen(false)} onClear={handleClearHistory} />
      )}
    </div>
  );
}

export default HorseRace;
