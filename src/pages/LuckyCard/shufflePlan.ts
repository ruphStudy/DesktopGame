import { CARD_COUNT } from "./types";

export const MIN_SHUFFLE_DURATION_MS = 3000;
export const MAX_SHUFFLE_DURATION_MS = 5000;

const BURST_COUNT = 4;
const SETTLE_DURATION_MS = 350;
const MAX_TRANSLATE_PX = 46;
const MAX_ROTATE_DEG = 18;

const IDENTITY_TRANSFORM = "translate(0px, 0px) rotate(0deg) scale(1)";

export interface ShuffleStep {
  durationMs: number;
  /** CSS transform string per card, index 0-9. */
  transforms: string[];
}

export interface ShufflePlan {
  winningCard: number;
  totalDurationMs: number;
  steps: ShuffleStep[];
}

function randomBetween(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

function randomShuffleTransform(): string {
  const x = randomBetween(-MAX_TRANSLATE_PX, MAX_TRANSLATE_PX);
  const y = randomBetween(-MAX_TRANSLATE_PX, MAX_TRANSLATE_PX);
  const rotate = randomBetween(-MAX_ROTATE_DEG, MAX_ROTATE_DEG);
  const scale = randomBetween(0.92, 1.06);
  return `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${rotate.toFixed(1)}deg) scale(${scale.toFixed(2)})`;
}

/**
 * Builds a full shuffle animation plan before any movement happens: the
 * winning card is decided by the caller up front and is never derived from
 * where any card visually ends up — every card (including the winner)
 * returns to its original grid position (identity transform) on the final
 * settle step, purely as a cosmetic shuffle.
 */
export function generateShufflePlan(winningCard: number): ShufflePlan {
  const totalDurationMs =
    MIN_SHUFFLE_DURATION_MS + Math.floor(Math.random() * (MAX_SHUFFLE_DURATION_MS - MIN_SHUFFLE_DURATION_MS));

  const burstWeights = Array.from({ length: BURST_COUNT }, () => 0.6 + Math.random());
  const burstWeightTotal = burstWeights.reduce((sum, weight) => sum + weight, 0);
  const burstBudgetMs = Math.max(0, totalDurationMs - SETTLE_DURATION_MS);
  const burstDurations = burstWeights.map((weight) => Math.round((weight / burstWeightTotal) * burstBudgetMs));

  const steps: ShuffleStep[] = burstDurations.map((durationMs) => ({
    durationMs,
    transforms: Array.from({ length: CARD_COUNT }, () => randomShuffleTransform()),
  }));

  steps.push({
    durationMs: SETTLE_DURATION_MS,
    transforms: Array.from({ length: CARD_COUNT }, () => IDENTITY_TRANSFORM),
  });

  return { winningCard, totalDurationMs, steps };
}
