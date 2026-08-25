import { HORSE_COUNT } from "./types";

export const MIN_RACE_DURATION_MS = 8000;
export const MAX_RACE_DURATION_MS = 12000;

const SEGMENT_COUNT = 6;
const LOSER_MIN_FINISH_PERCENT = 74;
const LOSER_MAX_FINISH_PERCENT = 94;

export interface RaceSegment {
  durationMs: number;
  /** Progress percent (0-100) per horse for this segment, index 0 -> horse 1. */
  positions: number[];
}

export interface RacePlan {
  winningHorse: number;
  totalDurationMs: number;
  segments: RaceSegment[];
}

/** Monotonic progress curve reaching exactly `target` on the final segment,
 * with independently randomized per-segment speed so different horses'
 * curves cross each other over the course of the race. */
function buildProgressSeries(target: number, segments: number): number[] {
  const weights = Array.from({ length: segments }, () => 0.4 + Math.random() * 1.2);
  const weightTotal = weights.reduce((sum, weight) => sum + weight, 0);

  let cumulative = 0;
  const series = weights.map((weight) => {
    cumulative += (weight / weightTotal) * target;
    return Math.min(target, cumulative);
  });

  series[series.length - 1] = target;
  return series;
}

/**
 * Builds a full race animation plan before any movement happens: the
 * winning horse is decided by the caller up front, and every other horse is
 * given a finish target strictly below 100% so the winner is always the
 * only horse to reach the finish line. The animation only visualizes this
 * pre-computed result.
 */
export function generateRacePlan(winningHorse: number): RacePlan {
  const totalDurationMs =
    MIN_RACE_DURATION_MS + Math.floor(Math.random() * (MAX_RACE_DURATION_MS - MIN_RACE_DURATION_MS));

  const durationWeights = Array.from({ length: SEGMENT_COUNT }, () => 0.6 + Math.random());
  const durationWeightTotal = durationWeights.reduce((sum, weight) => sum + weight, 0);
  const durations = durationWeights.map((weight) => Math.round((weight / durationWeightTotal) * totalDurationMs));
  durations[durations.length - 1] += totalDurationMs - durations.reduce((sum, duration) => sum + duration, 0);

  const finishTargets = Array.from({ length: HORSE_COUNT }, (_, index) => {
    const horseNumber = index + 1;
    if (horseNumber === winningHorse) return 100;
    return LOSER_MIN_FINISH_PERCENT + Math.random() * (LOSER_MAX_FINISH_PERCENT - LOSER_MIN_FINISH_PERCENT);
  });

  const seriesPerHorse = finishTargets.map((target) => buildProgressSeries(target, SEGMENT_COUNT));

  const segments: RaceSegment[] = Array.from({ length: SEGMENT_COUNT }, (_, segmentIndex) => ({
    durationMs: durations[segmentIndex],
    positions: seriesPerHorse.map((series) => series[segmentIndex]),
  }));

  return { winningHorse, totalDurationMs, segments };
}
