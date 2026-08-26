import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import GlowText from "../../components/GlowText";
import NeonButton from "../../components/NeonButton";
import NeonPanel from "../../components/NeonPanel";
import LuckyCardTable from "./LuckyCardTable";
import CardSelector from "./CardSelector";
import PlayerEntriesPanel from "./PlayerEntriesPanel";
import TimerDisplay from "./TimerDisplay";
import WinningCardPanel from "./WinningCardPanel";
import LuckyHistoryPanel from "./LuckyHistoryPanel";
import type { LuckyCardEntry } from "./types";
import { CARD_COUNT } from "./types";
import { generateWinningCard } from "./random";
import { generateShufflePlan } from "./shufflePlan";
import type { ShufflePlan } from "./shufflePlan";
import { playShuffleStartSound, playCardRevealSound, playRevealResultSound, playWinnerCheerSound } from "./sound";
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

const LUCKY_CARD_CONFIG_PREFIX = "luckyCard";
const DEFAULT_POINTS = "10";
const IDENTITY_TRANSFORM = "translate(0px, 0px) rotate(0deg) scale(1)";
const START_TRANSFORMS = Array(CARD_COUNT).fill(IDENTITY_TRANSFORM);
const REVEAL_PAUSE_MS = 500;
const CELEBRATION_DURATION_MS = 3000;

interface FormErrors {
  card?: string;
  points?: string;
}

function LuckyCard() {
  const navigate = useNavigate();

  const [roundStatus, setRoundStatus] = useState<RoundStatus>("OPEN");
  const [entries, setEntries] = useState<LuckyCardEntry[]>([]);

  const [playerName, setPlayerName] = useState("");
  const [selectedCard, setSelectedCard] = useState<number | null>(null);
  const [pointsInput, setPointsInput] = useState(DEFAULT_POINTS);
  const [errors, setErrors] = useState<FormErrors>({});
  const [revealError, setRevealError] = useState<string | null>(null);

  const [config, setConfig] = useState<GameConfig>(DEFAULT_GAME_CONFIG);

  const [cardTransforms, setCardTransforms] = useState<string[]>(START_TRANSFORMS);
  const [transitionMs, setTransitionMs] = useState(0);
  const [isRevealing, setIsRevealing] = useState(false);
  const [winningCard, setWinningCard] = useState<number | null>(null);
  const [winners, setWinners] = useState<GameWinner[]>([]);
  const [isCelebrating, setIsCelebrating] = useState(false);

  const [history, setHistory] = useState<GameRoundHistory[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);

  const isRevealingRef = useRef(false);
  const shuffleTimeoutsRef = useRef<number[]>([]);
  const celebrationTimeoutRef = useRef<number | null>(null);
  const configRef = useRef(config);
  const entriesRef = useRef(entries);
  const startRevealRef = useRef<() => void>(() => {});

  const canEdit = canMutateEntries(roundStatus);
  const canStartNewRound = roundStatus === "COMPLETED" && !isRevealing;

  useEffect(() => {
    configRef.current = config;
  }, [config]);

  useEffect(() => {
    entriesRef.current = entries;
  }, [entries]);

  // Reuses the shared countdown hook directly. Timer expiry auto-starts the
  // reveal only when configured to, and always through the same
  // `startReveal()` used by the manual button (via a ref so this callback
  // never captures a stale closure).
  const { remainingSeconds, start } = useCountdown({
    duration: DEFAULT_GAME_CONFIG.roundDurationSeconds,
    active: roundStatus === "OPEN",
    onExpire: () => {
      if (configRef.current.autoSpinEnabled && entriesRef.current.length > 0) {
        startRevealRef.current();
      }
    },
  });

  useEffect(() => {
    let cancelled = false;
    loadGameConfig(LUCKY_CARD_CONFIG_PREFIX).then((loaded) => {
      if (cancelled) return;
      setConfig(loaded);
      start(loaded.roundDurationSeconds);
    });

    loadRecentRoundHistory("LUCKY_CARD", MAX_HISTORY_ITEMS).then((records) => {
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

  // Clears any pending shuffle-step/celebration timers so nothing fires (or
  // plays a sound) after the page has been left.
  useEffect(() => {
    return () => {
      shuffleTimeoutsRef.current.forEach((id) => window.clearTimeout(id));
      if (celebrationTimeoutRef.current !== null) {
        window.clearTimeout(celebrationTimeoutRef.current);
      }
    };
  }, []);

  function resetForm() {
    setPlayerName("");
    setSelectedCard(null);
    setPointsInput(DEFAULT_POINTS);
    setErrors({});
  }

  function handleSelectCard(value: number) {
    setSelectedCard(value);
    setErrors((prev) => ({ ...prev, card: undefined }));
  }

  function handlePointsChange(value: string) {
    setPointsInput(value);
    setErrors((prev) => ({ ...prev, points: undefined }));
  }

  function handleAddEntry() {
    if (!canEdit) return;

    const nextErrors: FormErrors = {};
    if (selectedCard === null) {
      nextErrors.card = "Select a card.";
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
      selection: selectedCard,
      points: parsedPoints,
      existingEntryCount: getEntryCount(entries),
    });

    if (!result.ok) return;

    const entry: LuckyCardEntry = {
      id: result.entry.id,
      playerName: result.entry.playerName,
      card: result.entry.selection,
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

  function runShuffleStep(plan: ShufflePlan, index: number) {
    if (index >= plan.steps.length) {
      const timeoutId = window.setTimeout(() => revealWinner(plan), REVEAL_PAUSE_MS);
      shuffleTimeoutsRef.current.push(timeoutId);
      return;
    }

    const step = plan.steps[index];
    setTransitionMs(step.durationMs);
    setCardTransforms(step.transforms);

    const timeoutId = window.setTimeout(() => runShuffleStep(plan, index + 1), step.durationMs);
    shuffleTimeoutsRef.current.push(timeoutId);
  }

  function revealWinner(plan: ShufflePlan) {
    isRevealingRef.current = false;
    setIsRevealing(false);
    setRoundStatus("COMPLETED");

    const roundEntries = entriesRef.current;
    const matchedWinners = calculateWinners(
      roundEntries,
      (entry) => entry.card === plan.winningCard,
      (entry) => entry.card,
      configRef.current.winMultiplier,
    );

    setWinningCard(plan.winningCard);
    setWinners(matchedWinners);

    if (configRef.current.soundEnabled) {
      playCardRevealSound();
      window.setTimeout(() => {
        playRevealResultSound(matchedWinners.length > 0);
        if (matchedWinners.length > 0) {
          playWinnerCheerSound();
        }
      }, 150);
    }

    // Winning card always gets a highlight; the full flash/sparkle burst is
    // reserved for when a player actually won (smaller celebration
    // otherwise), settling back to the static highlight after a few seconds.
    setIsCelebrating(true);
    if (celebrationTimeoutRef.current !== null) {
      window.clearTimeout(celebrationTimeoutRef.current);
    }
    celebrationTimeoutRef.current = window.setTimeout(() => {
      setIsCelebrating(false);
      celebrationTimeoutRef.current = null;
    }, CELEBRATION_DURATION_MS);

    const roundHistoryEntry = createRoundHistory({
      gameType: "LUCKY_CARD",
      winningSelection: plan.winningCard,
      totalEntries: roundEntries.length,
      totalPoints: calculateTotalPoints(roundEntries),
      winners: matchedWinners,
    });
    setHistory((prev) => [roundHistoryEntry, ...prev].slice(0, MAX_HISTORY_ITEMS));
    // Fire-and-forget: durability is a nice-to-have, must not delay the UI.
    void persistRoundHistory(roundHistoryEntry);
  }

  function startReveal() {
    if (isRevealingRef.current || roundStatus !== "OPEN") return;

    if (entriesRef.current.length === 0) {
      setRevealError("Add at least one entry before revealing.");
      return;
    }

    setRevealError(null);
    isRevealingRef.current = true;
    setIsRevealing(true);
    setWinningCard(null);
    setWinners([]);
    setIsCelebrating(false);
    setCardTransforms(START_TRANSFORMS);
    setTransitionMs(0);
    setRoundStatus("LOCKED");

    if (configRef.current.soundEnabled) {
      playShuffleStartSound();
    }

    shuffleTimeoutsRef.current.forEach((id) => window.clearTimeout(id));
    shuffleTimeoutsRef.current = [];
    if (celebrationTimeoutRef.current !== null) {
      window.clearTimeout(celebrationTimeoutRef.current);
      celebrationTimeoutRef.current = null;
    }

    // The winner and the full shuffle plan are generated up front — the
    // animation only visualizes an already-decided result, never the other
    // way around.
    const winner = generateWinningCard();
    const plan = generateShufflePlan(winner);

    setRoundStatus("PLAYING");
    runShuffleStep(plan, 0);
  }

  useEffect(() => {
    startRevealRef.current = startReveal;
  });

  function handleNewRound() {
    if (isRevealingRef.current) return;
    setEntries([]);
    resetForm();
    setWinningCard(null);
    setWinners([]);
    setRevealError(null);
    setIsCelebrating(false);
    if (celebrationTimeoutRef.current !== null) {
      window.clearTimeout(celebrationTimeoutRef.current);
      celebrationTimeoutRef.current = null;
    }
    setCardTransforms(START_TRANSFORMS);
    setTransitionMs(0);
    setRoundStatus("OPEN");
    start(configRef.current.roundDurationSeconds);
    // Recent round history is intentionally preserved here.
  }

  function handleClearHistory() {
    setHistory([]);
    void clearPersistedRoundHistory("LUCKY_CARD");
  }

  const hasWinner = winners.length > 0;

  return (
    <div className="lucky-card-page">
      {isCelebrating && hasWinner && <div className="lucky-card-flash" aria-hidden="true" />}

      <header className="lucky-card-page__header">
        <div>
          <GlowText as="h1" color="pink" className="lucky-card-page__title">
            Lucky Card
          </GlowText>
          <p className="app-subtitle">Pick Your Lucky Card</p>
        </div>
        <div className="lucky-card-page__header-actions">
          <NeonButton color="pink" className="home__action-btn" onClick={() => setHistoryOpen(true)}>
            History
          </NeonButton>
          <NeonButton color="pink" className="home__action-btn" onClick={() => navigate("/home")}>
            Back to Home
          </NeonButton>
        </div>
      </header>

      <div className="lucky-card-page__body">
        <section className="lucky-card-left">
          <LuckyCardTable
            selected={selectedCard}
            onSelect={handleSelectCard}
            disabled={!canEdit}
            cardTransforms={cardTransforms}
            transitionMs={transitionMs}
            winningCard={winningCard}
            celebrating={isCelebrating}
          />
        </section>

        <section className="lucky-card-right">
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
              <label className="field-label">Select Card</label>
              <CardSelector selected={selectedCard} onSelect={handleSelectCard} disabled={!canEdit} />
              {errors.card && <p className="field-error">{errors.card}</p>}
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
            <WinningCardPanel
              value={winningCard}
              winners={winners}
              winMultiplier={config.winMultiplier}
              celebrating={isCelebrating}
              canStartNewRound={canStartNewRound}
              onNewRound={handleNewRound}
            />
          </div>

          {revealError && <p className="spin-error">{revealError}</p>}
          <NeonButton
            color="orange"
            className="spin-now-btn"
            onClick={startReveal}
            disabled={roundStatus !== "OPEN"}
          >
            <span className="spin-now-btn__title">{isRevealing ? "REVEALING..." : "Reveal Lucky Card"}</span>
          </NeonButton>
        </section>
      </div>

      {historyOpen && (
        <LuckyHistoryPanel history={history} onClose={() => setHistoryOpen(false)} onClear={handleClearHistory} />
      )}
    </div>
  );
}

export default LuckyCard;
